/**
 * Adding money to the member wallet with crypto, through ZazaPay.
 *
 * ZazaPay prices the deposit in Ghana cedis, which is also what the wallet holds, so nothing is converted here: the wallet
 * gains exactly the cedis the member asked for. It gains them once, and only after ZazaPay itself, asked by our server, says the
 * whole amount arrived. Anything else that brought money (late, cancelled, another amount or coin) waits for staff.
 *
 * Every change runs with the member's row locked, and the ledger row has the unique key `deposit:<id>`, so two messages at the
 * same moment cannot credit twice.
 */
import { randomUUID } from "node:crypto";
import { Router } from "express";
import { Prisma, type WalletDeposit, type WalletDepositStatus } from "@prisma/client";
import { ZAZAPAY_COINS, ZAZAPAY_MIN_MINOR, decimalToMinor, walletDepositSchema, type WalletDepositDto, type WalletDepositsView, type ZazapayCoin } from "@lazaada/shared";
import type { z } from "zod";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { notify } from "../notifications/service.js";
import { paymentConfig } from "../payments/config.js";
import { ProviderError, httpFetch } from "../payments/providers/types.js";
import { ZAZAPAY_FORGIVEN_UNITS, coinText, createZazapayClient, type ZazapayClient, type ZazapayLookup } from "../payments/providers/zazapay.js";
import { lockMember } from "./wallet.js";

type Db = Prisma.TransactionClient;
type Source = "MEMBER" | "PROVIDER" | "SYSTEM" | "ADMIN";

const MAX_OPEN = 5;
/** Buying coins can take hours. After this the cedi price is too old to honour without a person looking. */
const OPEN_HOURS = 24;
const LOOK_BACK_DAYS = 30;
const OUR_REFERENCE = /^DEP-/;
/** The ledger needs to say who recorded a credit; for these it was no member of staff. */
const ZAZAPAY_ACTOR = "zazapay";
/** Coins are dollars, one for one, and ZazaPay's fee has a fixed part, so its 50 dollar minimum holds for cedis too. */
const MIN_COIN_UNITS = BigInt(ZAZAPAY_MIN_MINOR) * 10_000n;

const coinOf = (d: { coin: string }) => ZAZAPAY_COINS[d.coin as ZazapayCoin];
const isOpen = (s: WalletDepositStatus): boolean => s === "PENDING" || s === "PROCESSING";

function client(): ZazapayClient | null {
  const cfg = paymentConfig();
  return cfg.live && cfg.zazapay.config ? createZazapayClient(cfg.zazapay.config, httpFetch) : null;
}

export function toDeposit(d: WalletDeposit): WalletDepositDto {
  const { asset, network } = coinOf(d);
  const received = coinText(d.receivedUnits);
  const left = d.payUnits === null || d.receivedUnits >= d.payUnits ? 0n : d.payUnits - d.receivedUnits;
  return {
    id: d.id, reference: d.reference, status: d.status, amountMinor: Number(d.amountMinor), asset, network, received, note: d.note,
    // no address once it is closed, so nobody sends to it
    payment: isOpen(d.status) && d.address && d.payUnits !== null
      ? { coin: d.coin as ZazapayCoin, asset, network, address: d.address, amount: coinText(d.payUnits), received, remaining: coinText(left) }
      : null,
    expiresAt: d.expiresAt.toISOString(), createdAt: d.createdAt.toISOString(),
  };
}

async function move(tx: Db, id: string, source: Source, data: Prisma.WalletDepositUpdateInput & { status: WalletDepositStatus }, detail?: Prisma.InputJsonValue): Promise<WalletDeposit> {
  await tx.walletDepositEvent.create({ data: { depositId: id, status: data.status, source, ...(detail === undefined ? {} : { detail }) } });
  return tx.walletDeposit.update({ where: { id }, data });
}

/** The one place a crypto deposit reaches the ledger. The unique key makes a second one impossible. */
async function credit(tx: Db, d: WalletDeposit, actorId: string): Promise<void> {
  await tx.walletTransaction.create({ data: { userId: d.userId, kind: "DEPOSIT", amountMinor: d.amountMinor, actorId, idempotencyKey: `deposit:${d.id}`, reason: `Crypto deposit (${d.reference})` } });
}

const tellMember = (d: WalletDeposit) =>
  notify([d.userId], { kind: "WALLET_DEPOSIT", title: "Money added to your wallet", body: `Deposit ${d.reference} has arrived.`, sender: "Lazaada Wallet", link: "/wallet" }).catch(() => undefined);

async function tellStaff(d: WalletDeposit): Promise<void> {
  console.warn(JSON.stringify({ event: "wallet.deposit_review", depositId: d.id, reference: d.reference }));
  const staff = await prisma.user.findMany({ where: { isAdmin: true, adminRole: "SUPER_ADMIN", status: "ACTIVE", deletedAt: null }, select: { id: true } });
  await notify(staff.map((s) => s.id), { kind: "WALLET_REVIEW", title: "A crypto deposit needs you", body: `Deposit ${d.reference}: ${d.note ?? "check it"}`, sender: "Lazaada Wallet", link: "/admin/users" });
}

/* ------------------------------------------------------------------ *
 * What a member can do
 * ------------------------------------------------------------------ */

export async function startDeposit(userId: string, input: z.infer<typeof walletDepositSchema>): Promise<WalletDeposit> {
  const amountMinor = decimalToMinor(input.amount, "GHS");
  const repeat = async (): Promise<WalletDeposit | null> => {
    const found = await prisma.walletDeposit.findUnique({ where: { idempotencyKey: input.key } });
    if (found && (found.userId !== userId || found.amountMinor !== amountMinor || found.coin !== input.coin)) throw new AppError(409, "KEY_REUSED", "This form was already submitted. Reload and try again.");
    return found;
  };
  const before = await repeat();
  if (before) return before;
  const zazapay = client();
  if (!zazapay) throw new AppError(409, "DEPOSITS_UNAVAILABLE", "Crypto deposits are not available right now.");

  let d: WalletDeposit;
  try {
    d = await prisma.$transaction(async (tx) => {
      const user = await lockMember(tx, userId);
      if (!user.canDeposit) throw new AppError(403, "DEPOSITS_DISABLED", "Deposits are turned off for this account. Contact support.");
      if ((await tx.walletDeposit.count({ where: { userId, status: { in: ["PENDING", "PROCESSING"] } } })) >= MAX_OPEN) throw new AppError(409, "TOO_MANY_PENDING", "You already have several deposits open. Finish or cancel one first.");
      return tx.walletDeposit.create({
        data: {
          userId, amountMinor, coin: input.coin, idempotencyKey: input.key, reference: `DEP-${randomUUID()}`, expiresAt: new Date(Date.now() + OPEN_HOURS * 3_600_000),
          events: { create: { status: "PENDING", source: "MEMBER" } },
        },
      });
    });
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    return (await repeat())!;
  }

  const fail = async (error: AppError): Promise<never> => {
    await prisma.$transaction((tx) => move(tx, d.id, "PROVIDER", { status: "FAILED", note: error.message }));
    throw error;
  };
  let made: Awaited<ReturnType<ZazapayClient["createCediPayment"]>>;
  try {
    made = await zazapay.createCediPayment({ reference: d.reference, coin: input.coin, amountMinor });
  } catch (e) {
    // The address was never shown, so nobody can pay it.
    if (e instanceof ProviderError && e.code === "ZAZAPAY_MINIMUM") return fail(new AppError(400, "DEPOSIT_TOO_SMALL", "The smallest crypto deposit is worth about 50 US dollars. Enter a larger amount."));
    return fail(new AppError(502, "PROVIDER_ERROR", e instanceof ProviderError ? e.message : "Crypto deposits are not working right now. Try again later."));
  }
  if (made.payUnits < MIN_COIN_UNITS) {
    const least = (MIN_COIN_UNITS * amountMinor + made.payUnits * 100n - 1n) / (made.payUnits * 100n); // whole cedis, rounded up
    return fail(new AppError(400, "DEPOSIT_TOO_SMALL", `The smallest crypto deposit is GH₵ ${least} right now, about 50 US dollars.`));
  }
  // A dollar has cost between 3.33 and 50 cedis in every rate this shop accepts. Outside that, the price is a mistake.
  const cedis = amountMinor * 10_000n;
  if (cedis * 3n < made.payUnits * 10n || cedis > made.payUnits * 50n) {
    console.error(JSON.stringify({ event: "wallet.deposit_bad_price", depositId: d.id }));
    return fail(new AppError(502, "PROVIDER_ERROR", "Crypto deposits are not working right now. Try again later."));
  }
  return prisma.$transaction((tx) => move(tx, d.id, "PROVIDER", { status: "PENDING", address: made.address, payUnits: made.payUnits, providerReference: made.id }, { transactionId: made.id, toSend: coinText(made.payUnits) }));
}

/** What ZazaPay's answer means for a deposit that is not credited yet. */
function verdict(d: WalletDeposit, p: ZazapayLookup, canDeposit: boolean): { status: WalletDepositStatus; note: string | null } {
  const review = (note: string) => ({ status: "REVIEW" as const, note });
  const { asset, chain } = coinOf(d);
  const closed = !isOpen(d.status) && d.status !== "EXPIRED"; // an expired one may have been paid in time and never reported
  if (p.confirmed) {
    if (p.currency !== "GHS" || p.priceUnits !== d.amountMinor * 10_000n || p.asset !== asset || p.chain !== chain) return review("The payment does not match this deposit.");
    if (d.payUnits === null || p.receivedUnits + ZAZAPAY_FORGIVEN_UNITS < d.payUnits) return review("Fewer coins arrived than were asked for.");
    if (closed) return review("The money arrived after this deposit was closed.");
    if ((p.creditedAt ?? new Date()) > d.expiresAt) return review("The money arrived after the time for this deposit had passed.");
    if (!canDeposit) return review("Deposits are turned off for this account.");
    return { status: "SUCCESSFUL", note: null };
  }
  if (p.ended && p.receivedUnits > 0n) return review("ZazaPay closed this payment after part of the money arrived.");
  if (p.ended && isOpen(d.status)) return { status: p.ended === "expired" ? "EXPIRED" : "FAILED", note: "ZazaPay closed this payment, so its address no longer works." };
  if (p.receivedUnits > 0n) return isOpen(d.status) ? { status: "PROCESSING", note: null } : review("Part of the money arrived after this deposit was closed.");
  if (d.status === "PENDING" && d.expiresAt < new Date()) return { status: "EXPIRED", note: "Nothing arrived in time." };
  return { status: d.status, note: d.note };
}

/** Asks ZazaPay about one deposit and applies the answer. The only way money from ZazaPay reaches a wallet by itself. */
export async function syncDeposit(id: string, source: Source): Promise<WalletDeposit> {
  const known = await prisma.walletDeposit.findUniqueOrThrow({ where: { id } });
  const zazapay = client();
  if (!zazapay) throw new ProviderError("PROVIDER_UNAVAILABLE", "ZazaPay is not configured", true);
  const p = await zazapay.lookup(known.providerReference ?? known.reference);
  const { d, was } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${known.userId} FOR UPDATE`;
    const user = await tx.user.findUniqueOrThrow({ where: { id: known.userId }, select: { canDeposit: true, deletedAt: true } });
    const now = await tx.walletDeposit.findUniqueOrThrow({ where: { id } });
    const same = { d: now, was: now.status };
    const more = p.receivedUnits > now.receivedUnits;
    // An answer that was already old when it got here says less has arrived than we know. Nothing to learn from it.
    if (p.receivedUnits < now.receivedUnits || (p.id !== null && now.providerReference !== null && p.id !== now.providerReference)) return same;
    const settled = now.status === "SUCCESSFUL" || now.status === "REVIEW";
    if ((settled || now.status === "REJECTED") && !more) return same;
    const next = settled ? { status: now.status, note: now.note } : verdict(now, p, user.canDeposit && !user.deletedAt);
    if (next.status === now.status && !more) return same;
    if (next.status === "SUCCESSFUL" && now.status !== "SUCCESSFUL") await credit(tx, now, ZAZAPAY_ACTOR);
    const d = await move(tx, id, source, { ...next, receivedUnits: p.receivedUnits, ...(next.status === "SUCCESSFUL" && !now.settledAt ? { settledAt: new Date() } : {}) },
      { transactionId: p.id, received: coinText(p.receivedUnits), asset: p.asset, chain: p.chain, ...(settled ? { extra: true } : {}) });
    return { d, was: now.status };
  });
  // told after it is saved; a notification problem never undoes it
  if (d.status !== was && d.status === "SUCCESSFUL") await tellMember(d);
  if (d.status !== was && d.status === "REVIEW") await tellStaff(d).catch(() => undefined);
  return d;
}

const own = async (userId: string, id: string): Promise<WalletDeposit> => {
  const d = await prisma.walletDeposit.findFirst({ where: { id, userId } });
  if (!d) throw new AppError(404, "DEPOSIT_NOT_FOUND", "Deposit not found");
  return d;
};

async function refreshOwn(userId: string, id: string): Promise<WalletDeposit> {
  const d = await own(userId, id);
  if (d.status === "FAILED") return d;
  try {
    return await syncDeposit(d.id, "MEMBER");
  } catch (e) {
    if (e instanceof ProviderError) throw new AppError(502, "PROVIDER_ERROR", e.message);
    throw e;
  }
}

async function cancelDeposit(userId: string, id: string): Promise<WalletDeposit> {
  const seen = await refreshOwn(userId, id); // money may have arrived since they last looked
  return prisma.$transaction(async (tx) => {
    await lockMember(tx, userId);
    const d = await tx.walletDeposit.findUniqueOrThrow({ where: { id: seen.id } });
    if (d.status === "CANCELLED") return d;
    if (d.status !== "PENDING") throw new AppError(409, "DEPOSIT_IN_FLIGHT", d.status === "PROCESSING" ? "Part of this deposit has arrived. Send the rest to the same address, or contact us for help." : "This deposit can no longer be cancelled.");
    return move(tx, d.id, "MEMBER", { status: "CANCELLED", note: "You cancelled this deposit." });
  });
}

/* ------------------------------------------------------------------ *
 * Staff, callbacks and the daily run
 * ------------------------------------------------------------------ */

export const depositsOf = async (userId: string, take: number): Promise<WalletDepositDto[]> =>
  (await prisma.walletDeposit.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take })).map(toDeposit);

/** Staff settle a deposit that waits for them. Approving credits the amount first asked for, and only if all of it arrived. */
export async function decideDeposit(userId: string, id: string, actorId: string, approve: boolean, note: string | null): Promise<WalletDeposit> {
  if (userId === actorId) throw new AppError(409, "OWN_ACCOUNT", "You cannot decide your own deposit.");
  const decided = await prisma.$transaction(async (tx) => {
    await lockMember(tx, userId);
    const d = await tx.walletDeposit.findFirst({ where: { id, userId } });
    if (!d) throw new AppError(404, "DEPOSIT_NOT_FOUND", "Deposit not found");
    if (d.status !== "REVIEW") throw new AppError(409, "ALREADY_DECIDED", "This deposit is not waiting for a decision.");
    if (!approve) return move(tx, id, "ADMIN", { status: "REJECTED", note: note ?? "Closed by our team.", decidedBy: actorId }, { actorId });
    if (d.payUnits === null || d.receivedUnits + ZAZAPAY_FORGIVEN_UNITS < d.payUnits) throw new AppError(409, "NOT_FULLY_PAID", "Only part of the money arrived. Close this deposit, then record what arrived with Adjust wallet.");
    await credit(tx, d, actorId);
    return move(tx, id, "ADMIN", { status: "SUCCESSFUL", note: null, decidedBy: actorId, settledAt: new Date() }, { actorId, ...(note ? { note } : {}) });
  });
  if (decided.status === "SUCCESSFUL") await tellMember(decided);
  return decided;
}

/** Finds a deposit from a callback. The body is only ever a lookup key. */
export async function depositForCallback(providerReference: string | null, reference: string | null): Promise<WalletDeposit | null> {
  const byProvider = providerReference ? await prisma.walletDeposit.findUnique({ where: { providerReference } }) : null;
  return byProvider ?? (reference ? prisma.walletDeposit.findUnique({ where: { reference } }) : null);
}

/** Writes something worth knowing (a payout) into a deposit's history, without changing it. */
export async function noteOnDeposit(d: WalletDeposit, detail: Prisma.InputJsonValue): Promise<void> {
  await prisma.walletDepositEvent.create({ data: { depositId: d.id, status: d.status, source: "PROVIDER", detail } });
}

/** The daily run: asks about every open deposit, then looks back for money on closed ones that no callback told us about. */
export async function recoverDeposits(limit = 100): Promise<{ checked: number; credited: number; unreadable: number; complete: boolean }> {
  const zazapay = client();
  if (!zazapay) return { checked: 0, credited: 0, unreadable: 0, complete: true };
  const { references, complete } = await zazapay.listPaid!(new Date(Date.now() - LOOK_BACK_DAYS * 86_400_000));
  const ours = references.filter((r) => OUR_REFERENCE.test(r));
  const [open, paid] = await Promise.all([
    prisma.walletDeposit.findMany({ where: { status: { in: ["PENDING", "PROCESSING"] }, expiresAt: { lt: new Date() } }, orderBy: { updatedAt: "asc" }, take: limit, select: { id: true } }),
    prisma.walletDeposit.findMany({ where: { reference: { in: ours }, status: { notIn: ["SUCCESSFUL", "REVIEW"] } }, select: { id: true } }),
  ]);
  const ids = [...new Set([...paid, ...open].map((d) => d.id))];
  let credited = 0;
  let unreadable = 0;
  for (const id of ids) {
    try {
      if ((await syncDeposit(id, "SYSTEM")).status === "SUCCESSFUL") credited += 1;
    } catch {
      unreadable += 1; // tomorrow's run looks again; the count goes to the log, because somebody may have paid
    }
  }
  return { checked: ids.length, credited, unreadable, complete };
}

export const depositsRouter = Router();

depositsRouter.get("/wallet/deposits", rateLimit(120, 60_000), async (req, res) => {
  const body: WalletDepositsView = { available: client() !== null, items: await depositsOf(requireUser(req), 20) };
  res.json(body);
});
depositsRouter.post("/wallet/deposits", rateLimit(10, 60_000), async (req, res) => {
  const id = requireUser(req);
  res.status(201).json(toDeposit(await startDeposit(id, parse(walletDepositSchema, req.body))));
});
depositsRouter.get("/wallet/deposits/:id", rateLimit(120, 60_000), async (req, res) => {
  res.json(toDeposit(await own(requireUser(req), param(req, "id"))));
});
depositsRouter.post("/wallet/deposits/:id/refresh", rateLimit(60, 60_000), async (req, res) => {
  res.json(toDeposit(await refreshOwn(requireUser(req), param(req, "id"))));
});
depositsRouter.post("/wallet/deposits/:id/cancel", rateLimit(20, 60_000), async (req, res) => {
  res.json(toDeposit(await cancelDeposit(requireUser(req), param(req, "id"))));
});
