import type { Request, RequestHandler } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { requireUser } from "../lib/errors.js";
import { findAdminProduct } from "../modules/catalog/products.js";
import { platformBps } from "../modules/payouts/service.js";

/** The record a path is about: "/sellers/<id>", "/commission/sellers/<id>", "/orders/<id>/payment". */
function target(path: string): { type: string; id: string | null; commission: boolean } {
  const parts = path.split("/").filter(Boolean);
  const commission = parts[0] === "commission";
  if (commission && parts.length > 1) parts.shift();
  return { type: parts[0] ?? "", id: parts[1] ?? null, commission };
}

/** The current values under the names the request uses. Null when there is nothing to compare with. */
async function current(req: Request): Promise<Record<string, unknown> | null> {
  const { type, id, commission } = target(req.path);
  if (type === "commission") return { percent: (await platformBps()) / 100 };
  if (!id) return null;
  const where = { id };
  if (type === "sellers") {
    const s = await prisma.seller.findUnique({ where });
    if (!s) return null;
    if (commission) return { percent: s.commissionBps === null ? null : s.commissionBps / 100 };
    return { ...s, rating: Number(s.rating.toString()), reason: s.statusReason };
  }
  if (type === "products") return { ...(await findAdminProduct(id)) };
  if (type === "categories") return prisma.category.findUnique({ where });
  if (type === "shipments") return prisma.shipment.findUnique({ where, select: { status: true } });
  if (type === "orders") return prisma.payment.findUnique({ where: { orderId: id }, select: { status: true, reference: true } });
  if (type === "users") {
    const u = await prisma.user.findUnique({ where, select: { isAdmin: true, adminRole: true } });
    return u ? { isAdmin: u.isAdmin, role: u.adminRole } : null;
  }
  return null;
}

/** Only the fields being sent, so the log says what changed and copies nothing else. */
async function previous(req: Request): Promise<Prisma.InputJsonObject | null> {
  const row = await current(req);
  if (!row) return null;
  const sent = Object.keys((req.body ?? {}) as object).filter((key) => Object.hasOwn(row, key));
  return sent.length ? (Object.fromEntries(sent.map((key) => [key, row[key]])) as Prisma.InputJsonObject) : null;
}

/** Logs every admin change. The row is written first, so nothing can change without one. */
export const auditAdmin: RequestHandler = async (req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const { type, id: entityId } = target(req.path);
  // A POST adds a record (a refund, a payout, a product), so there is no earlier value of what it sends.
  // Showing the parent's fields beside it (a payment's reference next to a refund's) would mislead.
  const before = req.method === "POST" ? null : await previous(req);
  const { id } = await prisma.adminAction.create({
    data: {
      actorId: requireUser(req),
      actorRole: (res.locals["adminRole"] as string | null | undefined) ?? null,
      action: `${req.method} ${req.path}`,
      entityType: type,
      entityId,
      ...(req.body ? { changes: req.body } : {}),
      ...(before ? { before } : {}),
    },
  });
  res.on("finish", () => {
    void prisma.adminAction.update({ where: { id }, data: { status: res.statusCode } }).catch((err: unknown) => console.error("audit outcome not saved", err));
  });
  next();
};
