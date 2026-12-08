import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { adminPaymentQuerySchema, type AdminPayment, type AdminPaymentDetail } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { dec } from "../catalog/products.js";

export const paymentsRouter = Router();

const include = {
  order: {
    select: {
      status: true,
      totalMinor: true,
      user: { select: { email: true } },
      shipments: { select: { id: true } },
    },
  },
} as const;
type Row = Prisma.PaymentGetPayload<{ include: typeof include }>;

const toPayment = (p: Row): AdminPayment => ({
  orderId: p.orderId,
  customer: p.order.user.email,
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
  const where: Prisma.PaymentWhereInput = {};
  if (q.status) where.status = q.status;
  if (q.method) where.method = q.method;
  if (q.verification === "verified") where.verified = true;
  if (q.verification === "unverified") where.verified = false;
  // "manual" is narrower than "unverified": an admin has actually marked it paid, but no provider did.
  if (q.verification === "manual") where.AND = [{ verified: false }, { paidAt: { not: null } }];
  if (q.from || q.to) {
    where.updatedAt = { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) };
  }
  if (q.q) {
    where.OR = [
      { reference: { contains: q.q, mode: "insensitive" } },
      { orderId: { contains: q.q, mode: "insensitive" } },
      { order: { user: { email: { contains: q.q, mode: "insensitive" } } } },
    ];
  }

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
