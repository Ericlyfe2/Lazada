import type { Prisma, Voucher } from "@prisma/client";
import { toMoney, type RateContext, type VoucherState, type VoucherView } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";

/**
 * Vouchers. An admin sets the terms; a customer claims one and uses it on one order.
 *
 * The budget is set aside when a voucher is claimed, not when it is used, so a claimed voucher never fails at checkout
 * because others were faster, and what can be spent is never more than the budget. Lazaada pays the discount: the
 * shops' share and commission are worked out on the full prices.
 */
type Db = Prisma.TransactionClient;

/** How many shoppers the budget covers. */
export const limitOf = (v: Pick<Voucher, "budgetMinor" | "discountMinor">): number => Number(v.budgetMinor / v.discountMinor);

/** The order a voucher is on. A cancelled order gives it back; there is at most one other (a unique index sees to that). */
const onOrder = (userId: string) => ({ where: { userId, status: { not: "CANCELLED" as const } }, take: 1, select: { id: true, cartId: true, payment: { select: { status: true, provider: true } } } }) satisfies Prisma.OrderFindManyArgs;
type OnOrder = Prisma.OrderGetPayload<ReturnType<typeof onOrder>>;
/** Placed to be paid online, and not paid yet: the customer can still go back to it, or it is let go. */
const unpaid = (o: OnOrder): boolean => o.payment?.status === "PENDING" && o.payment.provider !== null;

const REFUSED = {
  VOUCHER_NOT_CLAIMED: "Claim this voucher before you use it.",
  VOUCHER_PAUSED: "This voucher is not being accepted right now.",
  VOUCHER_ENDED: "This voucher has ended.",
  VOUCHER_IN_USE: "This voucher is on an order you have not paid for yet. Finish paying for that order in My orders, or check out without the voucher.",
  VOUCHER_USED: "You have already used this voucher.",
} as const;

export type VoucherCheck = { ok: true; voucher: Voucher } | { ok: false; code: keyof typeof REFUSED | "VOUCHER_MINIMUM"; message: string };

/**
 * Can this customer take this voucher off items worth `subtotalMinor` right now?
 * `cartId`: an unpaid order made from that cart does not count as a use, because checking out again reuses or replaces it.
 */
export async function checkVoucher(db: Db, q: { userId: string; voucherId: string; subtotalMinor: bigint; cartId?: string }, ctx: RateContext): Promise<VoucherCheck> {
  const no = (code: keyof typeof REFUSED): VoucherCheck => ({ ok: false, code, message: REFUSED[code] });
  const claim = await db.voucherClaim.findUnique({ where: { voucherId_userId: { voucherId: q.voucherId, userId: q.userId } }, include: { voucher: { include: { orders: onOrder(q.userId) } } } });
  if (!claim) return no("VOUCHER_NOT_CLAIMED");
  const { orders: [order], ...voucher } = claim.voucher;
  if (order && !(q.cartId && order.cartId === q.cartId)) return no(unpaid(order) ? "VOUCHER_IN_USE" : "VOUCHER_USED");
  if (voucher.paused) return no("VOUCHER_PAUSED");
  if (voucher.endsAt <= new Date()) return no("VOUCHER_ENDED");
  const short = voucher.minOrderMinor - q.subtotalMinor;
  if (short > 0n) return { ok: false, code: "VOUCHER_MINIMUM", message: `Add ${toMoney(short, ctx).formatted} more to use this voucher.` };
  return { ok: true, voucher };
}

/** The same for placing an order: refuses instead of answering. */
export async function requireVoucher(...args: Parameters<typeof checkVoucher>): Promise<Voucher> {
  const r = await checkVoucher(...args);
  if (!r.ok) throw new AppError(409, r.code, r.message);
  return r.voucher;
}

/** Takes one for this customer. Asking again is not an error and takes nothing more. */
export async function claimVoucher(userId: string, id: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // one claim of a voucher at a time, so the count below is still true when it is raised
    await tx.$queryRaw`SELECT id FROM vouchers WHERE id = ${id} FOR UPDATE`;
    const v = await tx.voucher.findUnique({ where: { id }, include: { claims: { where: { userId } } } });
    if (!v) throw new AppError(404, "VOUCHER_NOT_FOUND", "Voucher not found");
    if (v.claims.length > 0) return;
    const now = new Date();
    if (v.paused) throw new AppError(409, "VOUCHER_PAUSED", "This voucher cannot be claimed right now.");
    if (v.startsAt > now) throw new AppError(409, "VOUCHER_NOT_STARTED", "This voucher has not started yet.");
    if (v.endsAt <= now) throw new AppError(409, "VOUCHER_ENDED", REFUSED.VOUCHER_ENDED);
    if (v.claimedCount >= limitOf(v)) throw new AppError(409, "VOUCHER_GONE", "Every one of these vouchers has been claimed.");
    await tx.voucher.update({ where: { id }, data: { claimedCount: { increment: 1 } } });
    await tx.voucherClaim.create({ data: { voucherId: id, userId } });
  }, { maxWait: 10_000, timeout: 20_000 });
}

const ORDER: VoucherState[] = ["READY", "HELD", "OPEN", "GONE", "PAUSED", "USED", "ENDED"];

/** What can be claimed now, and everything this customer has claimed. Without a customer, only what can be claimed. */
export async function vouchersFor(userId: string | undefined, ctx: RateContext): Promise<VoucherView[]> {
  const now = new Date();
  const me = userId ?? ""; // matches nobody
  const rows = await prisma.voucher.findMany({
    where: { OR: [{ paused: false, startsAt: { lte: now }, endsAt: { gt: now } }, { claims: { some: { userId: me } } }] },
    orderBy: [{ endsAt: "asc" }, { id: "asc" }],
    include: { claims: { where: { userId: me } }, orders: onOrder(me) },
  });
  const state = (v: (typeof rows)[number]): VoucherState => {
    const order = v.orders[0];
    if (v.claims.length === 0) return v.claimedCount >= limitOf(v) ? "GONE" : "OPEN";
    if (order) return unpaid(order) ? "HELD" : "USED";
    return v.endsAt <= now ? "ENDED" : v.paused ? "PAUSED" : "READY";
  };
  return rows
    .map((v): VoucherView => ({
      id: v.id, name: v.name, discount: toMoney(v.discountMinor, ctx), minOrder: toMoney(v.minOrderMinor, ctx),
      endsAt: v.endsAt.toISOString(), state: state(v), orderId: v.orders[0]?.id ?? null,
    }))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
}
