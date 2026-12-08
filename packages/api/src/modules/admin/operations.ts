import { Router } from "express";
import { OrderStatus, type Prisma } from "@prisma/client";
import { adminUserPatchSchema, paymentPatchSchema, payoutCreateSchema, refundCreateSchema, commissionSchema, shopCommissionSchema, shipmentPatchSchema, type AdminActivityEntry, type AdminOrder, type AdminOverview, type AdminUser } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { dec } from "../catalog/products.js";
import { setShipmentStatus } from "../orders/fulfilment.js";
import { listPayouts, owedByShop, recordPayout } from "../payouts/service.js";
import { finance } from "../payouts/finance.js";
import { recordRefund, refundDue, refundedOn } from "../payouts/refunds.js";

export const operationsRouter = Router();
const LOW_STOCK = 5;

operationsRouter.get("/overview", async (_req, res) => {
  const [byStatus, paid, pendingSellers, lowStock, users, products] = await Promise.all([
    prisma.order.groupBy({ by: ["status"], _count: true }),
    prisma.payment.aggregate({ where: { status: "PAID" }, _sum: { amountMinor: true } }),
    prisma.seller.count({ where: { status: "PENDING" } }),
    prisma.productVariant.count({ where: { stock: { lte: LOW_STOCK }, product: { status: "ACTIVE" } } }),
    prisma.user.count(),
    prisma.product.count({ where: { status: "ACTIVE" } }),
  ]);
  const body: AdminOverview = {
    orders: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
    paidTotal: dec(paid._sum.amountMinor ?? 0n),
    pendingSellers,
    lowStock,
    users,
    products,
  };
  res.json(body);
});

const orderInclude = { user: { select: { email: true } }, payment: true, items: true, refunds: true, shipments: { include: { seller: { select: { name: true } } } } } as const;
const toAdminOrder = (o: Prisma.OrderGetPayload<{ include: typeof orderInclude }>): AdminOrder => ({
  id: o.id,
  email: o.user.email,
  status: o.status,
  placedAt: o.placedAt.toISOString(),
  total: dec(o.totalMinor),
  refundDue: dec(refundDue(o)),
  refunded: dec(refundedOn(o)),
  payment: o.payment ? { method: o.payment.method, status: o.payment.status, amount: dec(o.payment.amountMinor), reference: o.payment.reference, verified: o.payment.verified } : null,
  shipments: o.shipments.map((s) => ({ id: s.id, seller: s.seller.name, status: s.status })),
});
const loadOrder = async (id: string) => toAdminOrder(await prisma.order.findUniqueOrThrow({ where: { id }, include: orderInclude }));

operationsRouter.get("/orders", async (req, res) => {
  const status = Object.values(OrderStatus).find((s) => s === req.query["status"]);
  const rows = await prisma.order.findMany({ where: status ? { status } : {}, orderBy: { placedAt: "desc" }, take: 100, include: orderInclude });
  res.json({ items: rows.map(toAdminOrder) });
});

operationsRouter.patch("/shipments/:id", async (req, res) => {
  const { status } = parse(shipmentPatchSchema, req.body);
  const orderId = await setShipmentStatus(param(req, "id"), status);
  await bumpFeedVersion();
  res.json(await loadOrder(orderId));
});

// Records what an admin says happened. It never marks a payment verified: only a provider can.
operationsRouter.patch("/orders/:id/payment", async (req, res) => {
  const { status, reference } = parse(paymentPatchSchema, req.body);
  const orderId = param(req, "id");
  if (status === "REFUNDED") {
    await recordRefund(orderId, reference, requireUser(req));
    return void res.json(await loadOrder(orderId));
  }
  try {
    await prisma.$transaction(async (tx) => {
      const changed = await tx.payment.updateMany({
        where: { orderId, status: "PENDING" },
        data: { status, reference, paidAt: new Date() },
      });
      if (changed.count === 0) throw new AppError(409, "STATUS_NOT_ALLOWED", "Only a pending payment can be marked paid");
      const { amountMinor } = await tx.payment.findUniqueOrThrow({ where: { orderId } });
      await tx.paymentEvent.create({ data: { orderId, status, source: "MANUAL", amountMinor, reference, recordedBy: requireUser(req) } });
    });
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") {
      throw new AppError(409, "REFERENCE_USED", "That reference already paid another order");
    }
    throw e;
  }
  res.json(await loadOrder(orderId));
});

const userInclude = { shop: { select: { name: true } }, _count: { select: { orders: true } } } as const;
const toAdminUser = (u: Prisma.UserGetPayload<{ include: typeof userInclude }>): AdminUser => ({
  id: u.id, email: u.email, isAdmin: u.isAdmin, shop: u.shop?.name ?? null, orders: u._count.orders, createdAt: u.createdAt.toISOString(),
});

operationsRouter.get("/users", async (req, res) => {
  const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
  const rows = await prisma.user.findMany({
    where: q ? { email: { contains: q, mode: "insensitive" } } : {},
    orderBy: { createdAt: "desc" },
    take: 100,
    include: userInclude,
  });
  res.json({ items: rows.map(toAdminUser) });
});

operationsRouter.patch("/users/:id", async (req, res) => {
  const { isAdmin } = parse(adminUserPatchSchema, req.body);
  const id = param(req, "id");
  // keeps at least the acting admin, so the shop cannot lock itself out
  if (id === requireUser(req)) throw new AppError(409, "OWN_ROLE", "You cannot change your own role");
  if (!(await prisma.user.findUnique({ where: { id }, select: { id: true } }))) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  res.json(toAdminUser(await prisma.user.update({ where: { id }, data: { isAdmin }, include: userInclude })));
});

operationsRouter.post("/orders/:id/refunds", async (req, res) => {
  const b = parse(refundCreateSchema, req.body);
  const orderId = param(req, "id");
  await recordRefund(orderId, b.reference, requireUser(req), b.amount);
  res.status(201).json(await loadOrder(orderId));
});

operationsRouter.get("/activity", async (_req, res) => {
  const rows = await prisma.adminAction.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
  const admins = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId) } }, select: { id: true, email: true } });
  const items: AdminActivityEntry[] = rows.map((r) => ({
    id: r.id, admin: admins.find((a) => a.id === r.actorId)?.email ?? r.actorId, action: r.action, changes: r.changes, status: r.status, at: r.createdAt.toISOString(),
  }));
  res.json({ items });
});

operationsRouter.get("/payouts", async (_req, res) => {
  const [items, history] = await Promise.all([owedByShop(), listPayouts()]);
  res.json({ items, history });
});

operationsRouter.post("/payouts", async (req, res) => {
  const b = parse(payoutCreateSchema, req.body);
  res.status(201).json(await recordPayout(b.sellerId, b.amount, b.reference, requireUser(req)));
});

operationsRouter.get("/finance", async (_req, res) => {
  res.json(await finance());
});

operationsRouter.put("/commission", async (req, res) => {
  const { percent } = parse(commissionSchema, req.body);
  await prisma.commissionRate.create({ data: { bps: Math.round(percent * 100), setBy: requireUser(req) } });
  res.json({ percent });
});

operationsRouter.put("/commission/sellers/:id", async (req, res) => {
  const { percent } = parse(shopCommissionSchema, req.body);
  const changed = await prisma.seller.updateMany({ where: { id: param(req, "id") }, data: { commissionBps: percent === null ? null : Math.round(percent * 100) } });
  if (changed.count === 0) throw new AppError(404, "SELLER_NOT_FOUND", "Shop not found");
  res.json({ percent });
});
