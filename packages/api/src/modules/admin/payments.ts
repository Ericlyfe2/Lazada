import { Router } from "express";
import type { Prisma } from "@prisma/client";
import {
  adminPaymentQuerySchema,
  adminPaymentWindowSchema,
  paymentAttemptQuerySchema,
  type AdminPayment,
  type AdminPaymentQuery,
  type AdminPaymentAttempt,
  type AdminPaymentAttemptDetail,
  type AdminPaymentAttemptList,
  type AdminPaymentDetail,
  type FlashcoinAdminReport,
  type PaymentsSummary,
  type ProviderStatusReport,
  type ReconciliationReport,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { csvLine } from "../../lib/csv.js";
import { requirePermission } from "../../middleware/admin.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { dec } from "../catalog/products.js";
import { PROVIDER_LABELS } from "@lazaada/shared";
import { maskPhone } from "@lazaada/shared";
import { providerStatusReport, flashcoinReport, zazapayAccount } from "../payments/registry.js";
import { paystackRate } from "../payments/paystackCharge.js";
import { checkNodeHealth, latestNodeHealth } from "../flashcoin/service.js";
import { flashNodeConfig } from "../flashcoin/config.js";
import { reconcileAttempt } from "../payments/service.js";
import { contactOf } from "../delivery/service.js";
import { customerSearch, customerSelect, maskedContact } from "./customer.js";
import { buildPaymentsSummary, buildReconciliationReport } from "../payments/reconciliation.js";

export const paymentsRouter = Router();

const include = {
  order: {
    select: {
      status: true,
      totalMinor: true,
      user: { select: customerSelect },
      shipments: { select: { id: true } },
    },
  },
} as const;
type Row = Prisma.PaymentGetPayload<{ include: typeof include }>;

const toPayment = (p: Row): AdminPayment => ({
  orderId: p.orderId,
  customer: contactOf(p.order.user),
  method: p.method,
  status: p.status,
  amount: dec(p.amountMinor),
  reference: p.reference,
  verified: p.verified,
  paidAt: p.paidAt?.toISOString() ?? null,
  updatedAt: p.updatedAt.toISOString(),
  orderStatus: p.order.status,
  orderTotal: dec(p.order.totalMinor),
  sellerCount: p.order.shipments.length,
});

/** GET /admin/payments — server-side filters and pagination; never a whole-table download. */
paymentsRouter.get("/payments", requirePermission("payments:view"), async (req, res) => {
  const q = parse(adminPaymentQuerySchema, req.query);
  const where = paymentWhere(q);

  const [total, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      include,
      orderBy: { updatedAt: "desc" },
      skip: (q.page - 1) * q.take,
      take: q.take,
    }),
  ]);
  res.json({ items: rows.map(toPayment), total, page: q.page, take: q.take });
});

export const paymentWhere = (q: AdminPaymentQuery): Prisma.PaymentWhereInput => {
  const where: Prisma.PaymentWhereInput = {};
  if (q.status) where.status = q.status;
  if (q.method) where.method = q.method;
  if (q.verification === "verified") where.verified = true;
  if (q.verification === "unverified") where.verified = false;
  if (q.verification === "manual") where.AND = [{ verified: false }, { paidAt: { not: null } }];
  if (q.from || q.to) where.updatedAt = { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) };
  if (q.q) {
    where.OR = [
      { reference: { contains: q.q, mode: "insensitive" } },
      { orderId: { contains: q.q, mode: "insensitive" } },
      { order: { user: customerSearch(q.q) } },
    ];
  }
  return where;
};

const windowOf = (req: { query: unknown }) => {
  const q = parse(adminPaymentWindowSchema, req.query);
  return { from: q.from, to: q.to };
};

/** GET /admin/payments/summary — verified, manual and pending money kept apart, plus per-provider counts. */
paymentsRouter.get("/payments/summary", requirePermission("payments:view"), async (req, res) => {
  const body: PaymentsSummary = await buildPaymentsSummary(windowOf(req));
  res.json(body);
});

/** GET /admin/payments/reconciliation — every place the payment, attempt, webhook, ledger and refund records disagree. */
paymentsRouter.get("/payments/reconciliation", requirePermission("payments:view"), async (req, res) => {
  const body: ReconciliationReport = await buildReconciliationReport(windowOf(req));
  res.json(body);
});

const EXPORT_CAP = 5000;

/**
 * GET /admin/payments/export.csv — the same filters as the list. Customer emails are masked, wallet numbers are
 * never included, and every export is written to the admin audit log with the filters that were used.
 */
paymentsRouter.get("/payments/export.csv", rateLimit(10, 60_000), requirePermission("payments:view"), async (req, res) => {
  const q = parse(adminPaymentQuerySchema, req.query);
  const rows = await prisma.payment.findMany({ where: paymentWhere(q), include, orderBy: { updatedAt: "desc" }, take: EXPORT_CAP + 1 });
  const truncated = rows.length > EXPORT_CAP;
  const kept = truncated ? rows.slice(0, EXPORT_CAP) : rows;

  const kind = (p: Row): string => (p.verified ? "verified by provider" : p.status === "PAID" ? "recorded by hand" : "not paid");
  const lines = [
    csvLine(["Order", "Customer", "Method", "Status", "Amount (USD)", "Confirmation", "Reference", "Paid at", "Updated at", "Shops"]),
    ...kept.map((p) =>
      csvLine([p.orderId, maskedContact(p.order.user), p.method, p.status, dec(p.amountMinor), kind(p), p.reference, p.paidAt?.toISOString(), p.updatedAt.toISOString(), p.order.shipments.length]),
    ),
  ];
  if (truncated) lines.push(csvLine([`Export stopped at ${EXPORT_CAP} rows. Narrow the dates to see the rest.`]));

  await prisma.adminAction.create({
    data: {
      actorId: requireUser(req),
      actorRole: (res.locals["adminRole"] as string | null | undefined) ?? null,
      action: "GET /payments/export.csv",
      entityType: "payments",
      changes: { filters: req.query, rows: kept.length, truncated } as Prisma.InputJsonObject,
      status: 200,
    },
  });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="lazaada-payments-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.setHeader("Cache-Control", "no-store");
  const bom = String.fromCharCode(0xfeff); // so spreadsheets read the file as UTF-8
  res.send(`${bom}${lines.join("\r\n")}\r\n`);
});

/** GET /admin/payments/attempts — the online provider collection feed. Registered before /payments/:orderId. */
const attemptInclude = {
  order: { select: { user: { select: customerSelect } } },
  _count: { select: { events: true } },
} as const;
type AttemptRow = Prisma.PaymentAttemptGetPayload<{ include: typeof attemptInclude }>;

const toAttempt = (a: AttemptRow): AdminPaymentAttempt => ({
  id: a.id,
  orderId: a.orderId,
  customer: contactOf(a.order.user),
  provider: a.provider,
  providerLabel: PROVIDER_LABELS[a.provider],
  status: a.status,
  amount: dec(a.amountMinor),
  phoneMasked: a.phone ? maskPhone(a.phone) : null,
  internalReference: a.internalReference,
  providerReference: a.providerReference,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
  expiresAt: a.expiresAt.toISOString(),
  verifiedAt: a.verifiedAt?.toISOString() ?? null,
  failure: a.failureCode ? { code: a.failureCode, message: a.failureMessage ?? "The payment failed" } : null,
  eventCount: a._count.events,
});

paymentsRouter.get("/payments/attempts", requirePermission("payments:view"), async (req, res) => {
  const q = parse(paymentAttemptQuerySchema, req.query);
  const where: Prisma.PaymentAttemptWhereInput = {};
  if (q.provider) where.provider = q.provider;
  if (q.status) where.status = q.status;
  if (q.from || q.to) where.createdAt = { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) };
  if (q.q) {
    where.OR = [
      { id: { contains: q.q, mode: "insensitive" } },
      { orderId: { contains: q.q, mode: "insensitive" } },
      { internalReference: { contains: q.q, mode: "insensitive" } },
      { providerReference: { contains: q.q, mode: "insensitive" } },
      { order: { user: customerSearch(q.q) } },
    ];
  }
  const [total, rows] = await Promise.all([
    prisma.paymentAttempt.count({ where }),
    prisma.paymentAttempt.findMany({ where, include: attemptInclude, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.take, take: q.take }),
  ]);
  const body: AdminPaymentAttemptList = { items: rows.map(toAttempt), total, page: q.page, take: q.take };
  res.json(body);
});

/** Health of every payment provider: configured, available and exactly why not. */
/** GET /admin/payments/zazapay — the balances and payouts of the ZazaPay account. Reads only; nothing here can move money. */
paymentsRouter.get("/payments/zazapay", requirePermission("payments:view"), rateLimit(30, 60_000), async (_req, res) => {
  res.json(await zazapayAccount());
});

paymentsRouter.get("/payments/providers", requirePermission("payments:view"), async (_req, res) => {
  const body: ProviderStatusReport = providerStatusReport();
  // Paystack can be configured and still not be offered, because it has no exchange rate to charge at.
  const paystack = body.providers.find((p) => p.provider === "PAYSTACK");
  if (paystack?.available) {
    const found = await paystackRate();
    if ("problem" in found) Object.assign(paystack, { available: false, detail: found.problem });
  }
  res.json(body);
});

/** The Flashcoin go/no-go report the admin panel renders, including each blocking requirement. */
async function flashcoinAdminReport(): Promise<FlashcoinAdminReport> {
  const node = await latestNodeHealth(); // also primes the cache the payment gate reads
  const cfg = flashNodeConfig();
  const report = flashcoinReport();
  const reached = await prisma.flashcoinHealthCheck.findFirst({ where: { nodeReached: true }, orderBy: { checkedAt: "desc" }, select: { checkedAt: true } }).catch(() => null);
  return {
    ...report,
    node: node as FlashcoinAdminReport["node"],
    setup: { rpcMissing: cfg.missing, problems: cfg.problems, p2pPort: cfg.p2pPort, healthIntervalSeconds: cfg.healthIntervalSeconds },
    lastNodeReachedAt: reached?.checkedAt.toISOString() ?? null,
    failedChecks: report.requirements.filter((r) => r.status !== "PASS").map((r) => r.id),
  };
}

paymentsRouter.get("/payments/flashcoin", requirePermission("payments:view"), async (_req, res) => {
  res.json(await flashcoinAdminReport());
});

/**
 * Runs a fresh, real check (node RPC plus a bounded peer-to-peer probe). It takes no input, so nobody can supply
 * a result: statuses come only from what the node and the network answer. A failure is stored and shown as a failure.
 */
paymentsRouter.post("/payments/flashcoin/health-check", rateLimit(6, 60_000), requirePermission("payments:manage"), async (_req, res) => {
  await checkNodeHealth("ADMIN");
  res.json(await flashcoinAdminReport());
});

/** Re-queries the provider and applies the verified result. The only privileged attempt mutation. */
paymentsRouter.post("/payments/attempts/:id/reconcile", rateLimit(30, 60_000), requirePermission("payments:manage"), async (req, res) => {
  res.json(await reconcileAttempt(param(req, "id")));
});

paymentsRouter.get("/payments/attempts/:id", requirePermission("payments:view"), async (req, res) => {
  const id = param(req, "id");
  const row = await prisma.paymentAttempt.findUnique({ where: { id }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  const events = await prisma.paymentAttemptEvent.findMany({ where: { attemptId: id }, orderBy: { createdAt: "asc" } });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: row.orderId }, include: { payment: true } });
  const body: AdminPaymentAttemptDetail = {
    attempt: toAttempt(row),
    events: events.map((e) => ({ id: e.id, status: e.status, source: e.source, detail: e.detail, at: e.createdAt.toISOString() })),
    order: {
      id: order.id,
      status: order.status,
      customer: contactOf(row.order.user),
      total: dec(order.totalMinor),
      paymentStatus: order.payment?.status ?? null,
      paymentMethod: order.payment?.method ?? null,
    },
  };
  res.json(body);
});

/** GET /admin/payments/:orderId — the payment plus its append-only history. */
paymentsRouter.get("/payments/:orderId", requirePermission("payments:view"), async (req, res) => {
  const orderId = param(req, "orderId");
  const payment = await prisma.payment.findUnique({ where: { orderId }, include });
  if (!payment) throw new AppError(404, "PAYMENT_NOT_FOUND", "That order has no payment record");

  const rows = await prisma.paymentEvent.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
  const admins = await prisma.user.findMany({
    where: { id: { in: rows.map((r) => r.recordedBy).filter((id): id is string => Boolean(id)) } },
    select: { id: true, email: true },
  });

  const body: AdminPaymentDetail = {
    payment: toPayment(payment),
    events: rows.map((e) => ({
      id: e.id,
      status: e.status,
      source: e.source,
      amount: dec(e.amountMinor),
      reference: e.reference,
      recordedBy: e.recordedBy ? (admins.find((a) => a.id === e.recordedBy)?.email ?? e.recordedBy) : null,
      at: e.createdAt.toISOString(),
    })),
  };
  res.json(body);
});
