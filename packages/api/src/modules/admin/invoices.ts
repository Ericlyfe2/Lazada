import { Router } from "express";
import type { Prisma } from "@prisma/client";
import {
  METHOD_LABELS,
  PROVIDER_LABELS,
  adminPaymentQuerySchema,
  formatAddress,
  type AdminInvoice,
  type AdminInvoiceDetail,
  type AdminInvoiceList,
  type AdminPaymentQuery,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { csvLine } from "../../lib/csv.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { dec } from "../catalog/products.js";
import { contactOf } from "../delivery/service.js";
import { chargeView } from "../payments/paystackCharge.js";
import { refundedOn } from "../payouts/refunds.js";
import { customerSelect, maskedContact } from "./customer.js";
import { paymentWhere } from "./payments.js";

/**
 * Invoices. There is nothing to create and nothing to forget: every payment, however it is made and whatever state it is
 * in, gets its number from the database the moment it exists, and the document is read from the order's own frozen lines.
 */
export const invoicesRouter = Router();

const EXPORT_CAP = 5000;

export const invoiceNumber = (no: number): string => `INV-${String(no).padStart(6, "0")}`;

const include = {
  order: {
    select: {
      placedAt: true,
      user: { select: { ...customerSelect, firstName: true, lastName: true } },
      refunds: { select: { amountMinor: true } },
      paymentAttempts: { where: { status: "SUCCEEDED" }, orderBy: { verifiedAt: "desc" }, take: 1, select: { provider: true, metadata: true, chargeMinor: true, chargeCurrency: true, chargeRateScaled: true } },
    },
  },
} as const;
type Row = Prisma.PaymentGetPayload<{ include: typeof include }>;

/** What the customer really used. Until something is paid, only the chosen method is known. */
function methodUsed(p: Row): string {
  const won = p.order.paymentAttempts[0];
  const meta = (typeof won?.metadata === "object" && won.metadata !== null ? won.metadata : {}) as Record<string, unknown>;
  if (won?.provider === "STRIPE") return meta["stripeMethod"] === "crypto" ? "Crypto (Stripe)" : "Card (Stripe)";
  if (won?.provider === "PAYPAL") return meta["paypalMethod"] === "crypto" ? "Crypto (PayPal)" : "PayPal";
  if (won?.provider === "PAYSTACK") return "Paystack";
  return METHOD_LABELS[p.method] ?? p.method;
}

const toInvoice = (p: Row): AdminInvoice => ({
  number: invoiceNumber(p.invoiceNo),
  orderId: p.orderId,
  issuedAt: p.order.placedAt.toISOString(),
  customer: contactOf(p.order.user),
  method: p.method,
  methodLabel: methodUsed(p),
  status: p.status,
  total: dec(p.amountMinor),
  refunded: dec(refundedOn(p.order)),
  paidAt: p.paidAt?.toISOString() ?? null,
});

/** The payment filters, except that dates mean the invoice date and the search box also understands an invoice number. */
function invoiceWhere(q: AdminPaymentQuery): Prisma.PaymentWhereInput {
  const where = paymentWhere(q);
  if (q.from || q.to) {
    delete where.updatedAt;
    where.order = { placedAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } };
  }
  if (!q.q) return where;
  const digits = /^(?:INV-)?0*(\d{1,9})$/i.exec(q.q)?.[1];
  where.OR = [...(where.OR ?? []), { providerReference: { contains: q.q, mode: "insensitive" } }, ...(digits ? [{ invoiceNo: Number(digits) }] : [])];
  return where;
}

/** GET /admin/invoices: one row per payment, newest invoice first. */
invoicesRouter.get("/invoices", requirePermission("payments:view"), async (req, res) => {
  const q = parse(adminPaymentQuerySchema, req.query);
  const where = invoiceWhere(q);
  const [total, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({ where, include, orderBy: { invoiceNo: "desc" }, skip: (q.page - 1) * q.take, take: q.take }),
  ]);
  const body: AdminInvoiceList = { items: rows.map(toInvoice), total, page: q.page, take: q.take };
  res.json(body);
});

/** GET /admin/invoices/export.csv: the same filters. Emails are masked and the export is written to the audit log. */
invoicesRouter.get("/invoices/export.csv", rateLimit(10, 60_000), requirePermission("payments:view"), async (req, res) => {
  const q = parse(adminPaymentQuerySchema, req.query);
  const rows = await prisma.payment.findMany({ where: invoiceWhere(q), include, orderBy: { invoiceNo: "desc" }, take: EXPORT_CAP + 1 });
  const truncated = rows.length > EXPORT_CAP;
  const kept = rows.slice(0, EXPORT_CAP);
  const lines = [
    csvLine(["Invoice", "Invoice date", "Order", "Customer", "Method", "Status", "Total (USD)", "Refunded (USD)", "Paid at", "Reference"]),
    ...kept.map((p) => {
      const i = toInvoice(p);
      return csvLine([i.number, i.issuedAt, i.orderId, maskedContact(p.order.user), i.methodLabel, i.status, i.total, i.refunded, i.paidAt, p.providerReference ?? p.reference]);
    }),
  ];
  if (truncated) lines.push(csvLine([`Export stopped at ${EXPORT_CAP} rows. Narrow the dates to see the rest.`]));
  await prisma.adminAction.create({
    data: {
      actorId: requireUser(req),
      actorRole: (res.locals["adminRole"] as string | null | undefined) ?? null,
      action: "GET /invoices/export.csv",
      entityType: "invoices",
      changes: { filters: req.query, rows: kept.length, truncated } as Prisma.InputJsonObject,
      status: 200,
    },
  });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="lazaada-invoices-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(`${String.fromCharCode(0xfeff)}${lines.join("\r\n")}\r\n`);
});

/** The charge id the provider gave us (a PayPal capture, a Stripe payment intent, a Paystack transaction), from the attempt's own history. */
function chargeId(detail: unknown): string | null {
  const d = (typeof detail === "object" && detail !== null ? detail : {}) as Record<string, unknown>;
  const id = d["captureId"] ?? d["paymentIntent"] ?? d["transactionId"];
  return typeof id === "string" ? id : null;
}

/** GET /admin/invoices/:orderId: the whole document, ready to print. */
invoicesRouter.get("/invoices/:orderId", requirePermission("payments:view"), async (req, res) => {
  const orderId = param(req, "orderId");
  const payment = await prisma.payment.findUnique({ where: { orderId }, include });
  if (!payment) throw new AppError(404, "INVOICE_NOT_FOUND", "There is no invoice for that order");
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: true, address: true, shipments: { select: { sellerId: true, seller: { select: { name: true } } } }, refunds: { orderBy: { createdAt: "asc" } }, voucher: { select: { name: true } } },
  });
  const settled = await prisma.paymentAttemptEvent.findFirst({
    where: { status: "SUCCEEDED", attempt: { orderId, status: "SUCCEEDED" } },
    orderBy: { createdAt: "desc" },
    select: { detail: true },
  });
  const shops = new Map(order.shipments.map((s) => [s.sellerId, s.seller.name]));
  const taken = payment.status === "PAID" || payment.status === "REFUNDED";
  const account = [payment.order.user.firstName, payment.order.user.lastName].filter(Boolean).join(" ");
  const body: AdminInvoiceDetail = {
    ...toInvoice(payment),
    from: ["Lazaada", ...(process.env["INVOICE_BUSINESS_DETAILS"] ?? "").split("|").map((l) => l.trim()).filter(Boolean)],
    billTo: { name: order.address?.name ?? (account || contactOf(payment.order.user)), contact: contactOf(payment.order.user), address: order.address ? formatAddress(order.address) : null },
    lines: order.items.map((i) => ({
      title: i.titleSnapshot,
      shop: shops.get(i.sellerId ?? "") ?? "Shop",
      qty: i.qty,
      unitPrice: dec(i.unitPriceMinor),
      lineTotal: dec(i.unitPriceMinor * BigInt(i.qty)),
    })),
    subtotal: dec(order.subtotalMinor),
    shipping: dec(order.shippingMinor),
    tax: dec(order.taxMinor),
    discount: dec(order.discountMinor),
    voucher: order.voucher?.name ?? null,
    removed: dec(order.totalMinor - payment.amountMinor),
    paid: dec(taken ? payment.amountMinor : 0n),
    balanceDue: dec(payment.status === "PENDING" ? payment.amountMinor : 0n),
    confirmation: !taken ? "none" : payment.verified ? "provider" : "manual",
    provider: payment.provider ? PROVIDER_LABELS[payment.provider] : null,
    providerReference: payment.providerReference,
    transactionId: chargeId(settled?.detail),
    charge: payment.order.paymentAttempts[0] ? chargeView(payment.order.paymentAttempts[0]) : null,
    reference: payment.reference,
    refunds: order.refunds.map((r) => ({ amount: dec(r.amountMinor), reference: r.reference, at: r.createdAt.toISOString() })),
  };
  res.setHeader("Cache-Control", "no-store");
  res.json(body);
});
