import { Router } from "express";
import type { Prisma, Voucher } from "@prisma/client";
import { adminVoucherCreateSchema, adminVoucherPatchSchema, decimalToMinor, type AdminVoucher, type AdminVoucherStatus } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { dec } from "../catalog/products.js";
import { contactOf } from "../delivery/service.js";
import { limitOf } from "./service.js";

export const vouchersAdminRouter = Router();

function statusOf(v: Voucher, now = new Date()): AdminVoucherStatus {
  if (v.endsAt <= now) return "ENDED";
  if (v.paused) return "PAUSED";
  if (v.startsAt > now) return "SCHEDULED";
  return v.claimedCount >= limitOf(v) ? "ALL_CLAIMED" : "LIVE";
}

async function view(where: Prisma.VoucherWhereInput): Promise<AdminVoucher[]> {
  const rows = await prisma.voucher.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 200 });
  const [used, admins] = await Promise.all([
    prisma.order.groupBy({ by: ["voucherId"], where: { voucherId: { in: rows.map((v) => v.id) }, status: { not: "CANCELLED" } }, _count: true, _sum: { discountMinor: true } }),
    prisma.user.findMany({ where: { id: { in: rows.map((v) => v.createdBy) } }, select: { id: true, email: true, phone: true, firstName: true, lastName: true } }),
  ]);
  return rows.map((v) => {
    const admin = admins.find((a) => a.id === v.createdBy);
    const use = used.find((u) => u.voucherId === v.id);
    return {
      id: v.id, name: v.name, discount: dec(v.discountMinor), minOrder: dec(v.minOrderMinor), budget: dec(v.budgetMinor),
      startsAt: v.startsAt.toISOString(), endsAt: v.endsAt.toISOString(), status: statusOf(v),
      claimed: v.claimedCount, limit: limitOf(v), used: use?._count ?? 0, given: dec(use?._sum.discountMinor ?? 0n),
      createdBy: admin ? contactOf(admin) : v.createdBy, createdAt: v.createdAt.toISOString(),
    };
  });
}

/** What the activity log records as the values before a change. */
export async function voucherSnapshot(id: string): Promise<Record<string, unknown> | null> {
  const v = await prisma.voucher.findUnique({ where: { id } });
  return v ? { paused: v.paused, budget: dec(v.budgetMinor), endsAt: v.endsAt.toISOString() } : null;
}

vouchersAdminRouter.get("/vouchers", requirePermission("vouchers:view"), async (_req, res) => {
  res.json({ items: await view({}) });
});

vouchersAdminRouter.post("/vouchers", requirePermission("vouchers:manage"), async (req, res) => {
  const b = parse(adminVoucherCreateSchema, req.body);
  const { id } = await prisma.voucher.create({
    data: {
      name: b.name, discountMinor: decimalToMinor(b.discount, "USD"), minOrderMinor: decimalToMinor(b.minOrder, "USD"), budgetMinor: decimalToMinor(b.budget, "USD"),
      startsAt: new Date(b.startsAt), endsAt: new Date(b.endsAt), createdBy: requireUser(req),
    },
  });
  res.status(201).json((await view({ id }))[0]);
});

vouchersAdminRouter.patch("/vouchers/:id", requirePermission("vouchers:manage"), async (req, res) => {
  const b = parse(adminVoucherPatchSchema, req.body);
  const id = param(req, "id");
  await prisma.$transaction(async (tx) => {
    // the same lock as a claim: nobody claims one between the check and the new budget
    await tx.$queryRaw`SELECT id FROM vouchers WHERE id = ${id} FOR UPDATE`;
    const v = await tx.voucher.findUnique({ where: { id } });
    if (!v) throw new AppError(404, "VOUCHER_NOT_FOUND", "Voucher not found");
    const budgetMinor = b.budget === undefined ? v.budgetMinor : decimalToMinor(b.budget, "USD");
    const promised = BigInt(Math.max(v.claimedCount, 1)) * v.discountMinor;
    if (budgetMinor < promised) {
      throw new AppError(409, "BUDGET_TOO_LOW", v.claimedCount > 0 ? `Shoppers have already claimed $${dec(promised)} of this voucher, so the budget cannot be less.` : `The budget must cover at least one voucher of $${dec(v.discountMinor)}.`);
    }
    const endsAt = b.endsAt === undefined ? v.endsAt : new Date(b.endsAt);
    if (endsAt <= v.startsAt) throw new AppError(409, "END_BEFORE_START", "The end must be after the start");
    await tx.voucher.update({ where: { id }, data: { budgetMinor, endsAt, paused: b.paused ?? v.paused } });
  });
  res.json((await view({ id }))[0]);
});
