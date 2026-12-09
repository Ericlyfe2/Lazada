import { Router } from "express";
import { OrderStatus, type Prisma } from "@prisma/client";
import { can, decimalToMinor, type AdminRole, adminListQuerySchema, adminUserPatchSchema, paymentPatchSchema, payoutCreateSchema, refundCreateSchema, commissionSchema, shopCommissionSchema, shipmentPatchSchema, type AdminActivityEntry, type AdminOrder, type AdminOverview, type AdminUser } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { dec } from "../catalog/products.js";
import { setShipmentStatus } from "../orders/fulfilment.js";
import { listPayouts, owedByShop, recordPayout } from "../payouts/service.js";
import { finance } from "../payouts/finance.js";
import { recordRefund, refundDue, refundedOn } from "../payouts/refunds.js";

export const operationsRouter = Router();
const LOW_STOCK = 5;

export async function activity(take: number, where: Prisma.AdminActionWhereInput = {}): Promise<AdminActivityEntry[]> {
  const rows = await prisma.adminAction.findMany({ where, orderBy: { createdAt: "desc" }, take });
  const admins = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId) } }, select: { id: true, email: true } });
  return rows.map((r) => ({
    id: r.id, admin: admins.find((a) => a.id === r.actorId)?.email ?? r.actorId, role: r.actorRole, action: r.action, changes: r.changes, before: r.before, status: r.status, at: r.createdAt.toISOString(),
  }));
}

/** The same totals as the Finance tab, so the two never disagree. */
async function overviewMoney(): Promise<NonNullable<AdminOverview["money"]>> {
  const { totals: t } = await finance();
  return {
    collected: t.collected, verified: t.collectedVerified, commission: t.commissionEarned,
    sales: dec(decimalToMinor(t.commissionEarned, "GHS") + decimalToMinor(t.sellerShare, "GHS")),
    owedToShops: t.outstanding, toRefund: t.toRefund, refunded: t.refunded,
  };
}

operationsRouter.get("/overview", requirePermission("overview:view"), async (_req, res) => {
  // requirePermission has just read the role into res.locals
  const role = res.locals["adminRole"] as AdminRole;
  const [byStatus, money, recent, pendingSellers, approvedShops, lowStock, users, products] = await Promise.all([
    prisma.order.groupBy({ by: ["status"], _count: true }),
    can(role, "finance:view") ? overviewMoney() : null,
    can(role, "activity:view") ? activity(5) : null,
    prisma.seller.count({ where: { status: "PENDING" } }),
    prisma.seller.count({ where: { status: "APPROVED" } }),
    prisma.productVariant.count({ where: { stock: { lte: LOW_STOCK }, product: { status: "ACTIVE" } } }),
    prisma.user.count(),
    prisma.product.count({ where: { status: "ACTIVE" } }),
  ]);
  const body: AdminOverview = {
    orders: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
    money,
    activity: recent,
    pendingSellers,
    approvedShops,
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

operationsRouter.get("/orders", requirePermission("orders:view"), async (req, res) => {
  const status = Object.values(OrderStatus).find((s) => s === req.query["status"]);
  const { q, page, take = 25 } = parse(adminListQuerySchema, req.query);
  const where: Prisma.OrderWhereInput = {
    ...(status ? { status } : {}),
    ...(q ? { OR: [{ id: { contains: q, mode: "insensitive" } }, { user: { email: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({ where, orderBy: [{ placedAt: "desc" }, { id: "asc" }], skip: (page - 1) * take, take, include: orderInclude }),
  ]);
  res.json({ items: rows.map(toAdminOrder), total, page, take });
});

operationsRouter.patch("/shipments/:id", requirePermission("orders:manage"), async (req, res) => {
  const { status } = parse(shipmentPatchSchema, req.body);
  const orderId = await setShipmentStatus(param(req, "id"), status);
  await bumpFeedVersion();
  res.json(await loadOrder(orderId));
});

// Records what an admin says happened. It never marks a payment verified: only a provider can.
operationsRouter.patch("/orders/:id/payment", requirePermission("payments:manage"), async (req, res) => {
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
  id: u.id, email: u.email, isAdmin: u.isAdmin, adminRole: u.adminRole, shop: u.shop?.name ?? null, orders: u._count.orders, createdAt: u.createdAt.toISOString(),
});

operationsRouter.get("/users", requirePermission("customers:view"), async (req, res) => {
  const { q, page, take = 25 } = parse(adminListQuerySchema, req.query);
  const where: Prisma.UserWhereInput = q ? { email: { contains: q, mode: "insensitive" } } : {};
  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * take, take, include: userInclude }),
  ]);
  res.json({ items: rows.map(toAdminUser), total, page, take });
});

operationsRouter.patch("/users/:id", requirePermission("admins:manage"), async (req, res) => {
  const b = parse(adminUserPatchSchema, req.body);
  const id = param(req, "id");
  // keeps at least the acting admin, so the shop cannot lock itself out
  if (id === requireUser(req)) throw new AppError(409, "OWN_ROLE", "You cannot change your own role");
  const target = await prisma.user.findUnique({ where: { id }, select: { isAdmin: true, adminRole: true } });
  if (!target) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  const isAdmin = b.isAdmin ?? target.isAdmin;
  // turning access off drops the old role with it
  const role = b.role !== undefined ? b.role : isAdmin ? target.adminRole : null;
  if (isAdmin && !role) throw new AppError(400, "VALIDATION_ERROR", "Choose a role for an admin");
  if (!isAdmin && role) throw new AppError(400, "VALIDATION_ERROR", "Turn admin access off instead of keeping a role");
  // Only a super admin reaches this point, and nobody may change their own role, so at least one
  // super admin always remains to grant roles.
  const updated = await prisma.user.update({
    where: { id },
    data: { isAdmin, adminRole: isAdmin ? role : null },
    include: userInclude,
  });
  res.json(toAdminUser(updated));
});

operationsRouter.post("/orders/:id/refunds", requirePermission("payments:manage"), async (req, res) => {
  const b = parse(refundCreateSchema, req.body);
  const orderId = param(req, "id");
  await recordRefund(orderId, b.reference, requireUser(req), b.amount);
  res.status(201).json(await loadOrder(orderId));
});

operationsRouter.get("/activity", requirePermission("activity:view"), async (_req, res) => {
  res.json({ items: await activity(200) });
});

operationsRouter.get("/payouts", requirePermission("payouts:view"), async (_req, res) => {
  const [items, history] = await Promise.all([owedByShop(), listPayouts()]);
  res.json({ items, history });
});

operationsRouter.post("/payouts", requirePermission("payouts:manage"), async (req, res) => {
  const b = parse(payoutCreateSchema, req.body);
  res.status(201).json(await recordPayout(b.sellerId, b.amount, b.reference, requireUser(req)));
});

operationsRouter.get("/finance", requirePermission("finance:view"), async (_req, res) => {
  res.json(await finance());
});

operationsRouter.put("/commission", requirePermission("finance:manage"), async (req, res) => {
  const { percent } = parse(commissionSchema, req.body);
  await prisma.commissionRate.create({ data: { bps: Math.round(percent * 100), setBy: requireUser(req) } });
  res.json({ percent });
});

operationsRouter.put("/commission/sellers/:id", requirePermission("finance:manage"), async (req, res) => {
  const { percent } = parse(shopCommissionSchema, req.body);
  const changed = await prisma.seller.updateMany({ where: { id: param(req, "id") }, data: { commissionBps: percent === null ? null : Math.round(percent * 100) } });
  if (changed.count === 0) throw new AppError(404, "SELLER_NOT_FOUND", "Shop not found");
  res.json({ percent });
});
