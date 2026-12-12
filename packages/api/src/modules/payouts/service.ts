import type { Prisma } from "@prisma/client";
import type { Earnings, PayoutOwed, PayoutView } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { dec } from "../catalog/products.js";

export const DEFAULT_BPS = 1000; // 10%, until an admin sets another rate

export const platformBps = async (): Promise<number> =>
  (await prisma.commissionRate.findFirst({ orderBy: { createdAt: "desc" } }))?.bps ?? DEFAULT_BPS;

/** Lazaada's cut of a shipment's item total, to the nearest pesewa. */
export const commissionOn = (itemsMinor: bigint, bps: number = DEFAULT_BPS): bigint => (itemsMinor * BigInt(bps) + 5000n) / 10000n;

const include = { order: { include: { payment: true, items: true } } } as const;

const ONLINE_METHODS = new Set<string>(["MTN_MOMO", "TELECEL_CASH", "FLASH", "STRIPE"]);
/** Paid, and for an online method confirmed by the provider. Hand-recorded online payments do not make a shop due. */
const settled = (p: { status: string; method: string; verified: boolean } | null | undefined): boolean =>
  p?.status === "PAID" && (!ONLINE_METHODS.has(p.method) || p.verified);

/** What one shop is due, still waiting for, and has to give back. */
export async function balance(db: Prisma.TransactionClient, sellerId: string) {
  // ponytail: reads every unsettled shipment of the shop; sum in SQL if a shop reaches thousands
  const rows = await db.shipment.findMany({ where: { sellerId, reversalPayoutId: null }, include });
  const due: string[] = [];
  const back: string[] = [];
  let dueMinor = 0n;
  let waitingMinor = 0n;
  let backMinor = 0n;
  for (const s of rows) {
    const share = s.order.items.filter((i) => i.sellerId === sellerId).reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n) - s.commissionMinor;
    const payment = s.order.payment?.status;
    const lost = s.status === "CANCELLED" || s.status === "RETURNED" || payment === "REFUNDED" || payment === "VOID";
    if (s.payoutId) {
      if (lost) { back.push(s.id); backMinor += share; }
    } else if (!lost) {
      if (s.status === "DELIVERED" && settled(s.order.payment)) { due.push(s.id); dueMinor += share; }
      else waitingMinor += share;
    }
  }
  return { due, back, dueMinor, waitingMinor, backMinor, owedMinor: dueMinor - backMinor };
}

const toPayout = (p: { id: string; amountMinor: bigint; reference: string; createdAt: Date; seller: { name: string } }): PayoutView => ({
  id: p.id, seller: p.seller.name, amount: dec(p.amountMinor), reference: p.reference, createdAt: p.createdAt.toISOString(),
});

export async function listPayouts(sellerId?: string): Promise<PayoutView[]> {
  const rows = await prisma.payout.findMany({
    where: sellerId ? { sellerId } : {}, orderBy: { createdAt: "desc" }, take: 100, include: { seller: { select: { name: true } } },
  });
  return rows.map(toPayout);
}

export async function earnings(sellerId: string): Promise<Earnings> {
  const [shop, platform, b, paid, payouts] = await Promise.all([
    prisma.seller.findUniqueOrThrow({ where: { id: sellerId }, select: { commissionBps: true } }),
    platformBps(),
    balance(prisma, sellerId),
    prisma.payout.aggregate({ where: { sellerId }, _sum: { amountMinor: true } }),
    listPayouts(sellerId),
  ]);
  return {
    commissionPercent: (shop.commissionBps ?? platform) / 100,
    due: dec(b.dueMinor), waiting: dec(b.waitingMinor), deductions: dec(b.backMinor), owed: signed(b.owedMinor),
    paid: dec(paid._sum.amountMinor ?? 0n), payouts,
  };
}

/** A shop can owe Lazaada after a return, so this one may be negative. */
export const signed = (minor: bigint): string => (minor < 0n ? `-${dec(-minor)}` : dec(minor));

export async function owedByShop(): Promise<PayoutOwed[]> {
  const sellers = await prisma.seller.findMany({ where: { isPlatform: false, shipments: { some: { reversalPayoutId: null } } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const rows = [];
  for (const s of sellers) {
    const b = await balance(prisma, s.id);
    if (b.owedMinor !== 0n || b.waitingMinor !== 0n) rows.push({ sellerId: s.id, seller: s.name, owed: signed(b.owedMinor), waiting: dec(b.waitingMinor) });
  }
  return rows;
}

/** Records a transfer already sent. The amount must still be what is owed. */
export async function recordPayout(sellerId: string, amount: string, reference: string, adminId: string): Promise<PayoutView> {
  return prisma.$transaction(async (tx) => {
    // one payout per shop at a time, so nothing is paid twice
    await tx.$queryRaw`SELECT id FROM sellers WHERE id = ${sellerId} FOR UPDATE`;
    // Lazaada's own shop keeps its sales, so there is nobody to pay
    if ((await tx.seller.findUnique({ where: { id: sellerId }, select: { isPlatform: true } }))?.isPlatform) throw new AppError(409, "PLATFORM_SHOP", "This is Lazaada's own shop; there is nobody to pay");
    const b = await balance(tx, sellerId);
    if (b.owedMinor <= 0n) throw new AppError(409, "NOTHING_DUE", "Nothing is owed to this shop");
    if (dec(b.owedMinor) !== amount) throw new AppError(409, "AMOUNT_CHANGED", `This shop is now owed ${dec(b.owedMinor)}; reload and check`);
    // one transfer pays one shop once; the lock covers two shops being recorded at the same moment
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${reference}))) AS held`;
    if (await tx.payout.findFirst({ where: { reference }, select: { id: true } })) {
      throw new AppError(409, "REFERENCE_USED", "That reference was already used for a payout");
    }
    const payout = await tx.payout.create({
      data: { sellerId, amountMinor: b.owedMinor, reference, recordedBy: adminId },
      include: { seller: { select: { name: true } } },
    });
    await tx.shipment.updateMany({ where: { id: { in: b.due } }, data: { payoutId: payout.id } });
    await tx.shipment.updateMany({ where: { id: { in: b.back } }, data: { reversalPayoutId: payout.id } });
    return toPayout(payout);
  }, { maxWait: 10_000, timeout: 20_000 });
}
