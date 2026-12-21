/**
 * The member wallet: an append-only ledger in Ghana pesewas. Nothing in this file moves money: staff record
 * what they have confirmed outside the app, and members can ask. Crypto deposits, which ZazaPay confirms, are in deposits.ts.
 */
import { Router } from "express";
import { Prisma, type WalletTransaction, type WalletRequest, type WalletTxKind } from "@prisma/client";
import { decimalToMinor, walletRequestSchema, type WalletRequestDto, type WalletSummary, type WalletTx, type WalletView } from "@lazaada/shared";
import type { z } from "zod";
import type { walletAdjustSchema } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { notify } from "../notifications/service.js";

type Db = Prisma.TransactionClient;
const MAX_PENDING = 5;

/** Locks the member's row until the transaction ends, so two changes to one wallet cannot both pass a balance check. */
export async function lockMember(tx: Db, userId: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, deletedAt: true, canDeposit: true, canWithdraw: true } });
  if (!user || user.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  return user;
}

async function totals(db: Db, userId: string) {
  const [sums, held] = await Promise.all([
    db.walletTransaction.groupBy({ by: ["kind"], where: { userId }, _sum: { amountMinor: true } }),
    db.walletRequest.aggregate({ where: { userId, status: "PENDING", kind: "WITHDRAWAL" }, _sum: { amountMinor: true } }),
  ]);
  const of = (k: WalletTxKind) => sums.find((s) => s.kind === k)?._sum.amountMinor ?? 0n;
  return {
    balance: of("DEPOSIT") + of("CREDIT") - of("WITHDRAWAL") - of("DEBIT"),
    deposits: of("DEPOSIT"),
    withdrawals: of("WITHDRAWAL"),
    promo: of("PROMO_CREDIT") - of("PROMO_DEBIT"),
    held: held._sum.amountMinor ?? 0n,
  };
}

export async function walletSummary(userId: string, db: Db = prisma): Promise<WalletSummary> {
  const t = await totals(db, userId);
  return { balanceMinor: Number(t.balance), depositsMinor: Number(t.deposits), withdrawalsMinor: Number(t.withdrawals), promoMinor: Number(t.promo), heldMinor: Number(t.held) };
}

export const toTx = (t: WalletTransaction, by: string | null): WalletTx => ({ id: t.id, kind: t.kind, amountMinor: Number(t.amountMinor), reason: t.reason, at: t.createdAt.toISOString(), by });
export const toRequest = (r: WalletRequest): WalletRequestDto => ({
  id: r.id, kind: r.kind, amountMinor: Number(r.amountMinor), reference: r.reference, status: r.status,
  createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null, decisionNote: r.decisionNote,
});

const isDuplicate = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** A repeat of a submission already recorded returns that record; the same key for anything else is refused. */
function sameAs(found: WalletTransaction, userId: string, kind: WalletTxKind, amount: bigint) {
  if (found.userId !== userId || found.kind !== kind || found.amountMinor !== amount) {
    throw new AppError(409, "KEY_REUSED", "This form was already submitted. Close it and start again.");
  }
  return { transaction: found, replayed: true };
}

export async function adjustWallet(userId: string, actorId: string, input: z.infer<typeof walletAdjustSchema>) {
  if (userId === actorId) throw new AppError(409, "OWN_ACCOUNT", "You cannot adjust your own wallet.");
  const amount = decimalToMinor(input.amount, "GHS");
  const kind: WalletTxKind = input.bucket === "PROMO" ? (input.direction === "CREDIT" ? "PROMO_CREDIT" : "PROMO_DEBIT") : input.direction;
  const before = await prisma.walletTransaction.findUnique({ where: { idempotencyKey: input.key } });
  if (before) return sameAs(before, userId, kind, amount);
  try {
    return await prisma.$transaction(async (tx) => {
      await lockMember(tx, userId);
      if (input.direction === "DEBIT") {
        const t = await totals(tx, userId);
        const available = input.bucket === "PROMO" ? t.promo : t.balance - t.held;
        if (amount > available) throw new AppError(409, "INSUFFICIENT_BALANCE", "That is more than the wallet holds. A balance cannot go below zero.");
      }
      const transaction = await tx.walletTransaction.create({ data: { userId, kind, amountMinor: amount, reason: input.reason, actorId, idempotencyKey: input.key } });
      return { transaction, replayed: false };
    });
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    return sameAs(await prisma.walletTransaction.findUniqueOrThrow({ where: { idempotencyKey: input.key } }), userId, kind, amount);
  }
}

export async function createRequest(userId: string, input: z.infer<typeof walletRequestSchema>): Promise<WalletRequest> {
  const amount = decimalToMinor(input.amount, "GHS");
  const repeat = async () => {
    const found = await prisma.walletRequest.findUnique({ where: { idempotencyKey: input.key } });
    if (found && (found.userId !== userId || found.kind !== input.kind || found.amountMinor !== amount)) throw new AppError(409, "KEY_REUSED", "This form was already submitted. Reload and try again.");
    return found;
  };
  const before = await repeat();
  if (before) return before;
  try {
    return await prisma.$transaction(async (tx) => {
      const user = await lockMember(tx, userId);
      if (input.kind === "DEPOSIT" && !user.canDeposit) throw new AppError(403, "DEPOSITS_DISABLED", "Deposits are turned off for this account. Contact support.");
      if (input.kind === "WITHDRAWAL" && !user.canWithdraw) throw new AppError(403, "WITHDRAWALS_DISABLED", "Withdrawals are turned off for this account. Contact support.");
      if ((await tx.walletRequest.count({ where: { userId, status: "PENDING" } })) >= MAX_PENDING) throw new AppError(409, "TOO_MANY_PENDING", "You already have several requests waiting. Wait for a decision first.");
      if (input.kind === "WITHDRAWAL") {
        const t = await totals(tx, userId);
        if (amount > t.balance - t.held) throw new AppError(409, "INSUFFICIENT_BALANCE", "That is more than your available balance.");
      }
      return tx.walletRequest.create({ data: { userId, kind: input.kind, amountMinor: amount, reference: input.reference, idempotencyKey: input.key } });
    });
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    return (await repeat())!;
  }
}

/** Approving is the statement that the money really moved; it is recorded once. */
export async function decideRequest(userId: string, requestId: string, actorId: string, approve: boolean, note: string | null): Promise<WalletRequest> {
  if (userId === actorId) throw new AppError(409, "OWN_ACCOUNT", "You cannot decide your own request.");
  const decided = await prisma.$transaction(async (tx) => {
    const user = await lockMember(tx, userId);
    const request = await tx.walletRequest.findFirst({ where: { id: requestId, userId } });
    if (!request) throw new AppError(404, "REQUEST_NOT_FOUND", "Request not found");
    if (request.status !== "PENDING") throw new AppError(409, "ALREADY_DECIDED", "This request has already been decided.");
    if (approve) {
      if (request.kind === "DEPOSIT" && !user.canDeposit) throw new AppError(409, "DEPOSITS_DISABLED", "Deposits are turned off for this member.");
      if (request.kind === "WITHDRAWAL" && !user.canWithdraw) throw new AppError(409, "WITHDRAWALS_DISABLED", "Withdrawals are turned off for this member.");
      if (request.kind === "WITHDRAWAL" && request.amountMinor > (await totals(tx, userId)).balance) throw new AppError(409, "INSUFFICIENT_BALANCE", "The balance no longer covers this withdrawal.");
      await tx.walletTransaction.create({
        data: {
          userId, kind: request.kind, amountMinor: request.amountMinor, actorId, requestId: request.id, idempotencyKey: `request:${request.id}`,
          reason: note || `${request.kind === "DEPOSIT" ? "Deposit" : "Withdrawal"} approved (${request.reference})`,
        },
      });
    }
    return tx.walletRequest.update({ where: { id: request.id }, data: { status: approve ? "APPROVED" : "REJECTED", decidedBy: actorId, decidedAt: new Date(), decisionNote: note } });
  });
  // told after the decision is saved; a notification problem never undoes it
  const what = decided.kind === "DEPOSIT" ? "deposit" : "withdrawal";
  await notify([userId], {
    kind: approve ? "WALLET_APPROVED" : "WALLET_REJECTED",
    title: `Your ${what} request was ${approve ? "approved" : "not approved"}`,
    body: `Request ${decided.reference}${!approve && note ? `: ${note}` : ""}`,
    sender: "Lazaada Wallet", link: "/wallet",
  }).catch(() => undefined);
  return decided;
}

export const walletRouter = Router();

walletRouter.get("/wallet", rateLimit(120, 60_000), async (req, res) => {
  const id = requireUser(req);
  const user = await prisma.user.findUniqueOrThrow({ where: { id }, select: { walletCode: true, canDeposit: true, canWithdraw: true } });
  const [summary, transactions, requests] = await Promise.all([
    walletSummary(id),
    prisma.walletTransaction.findMany({ where: { userId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
    prisma.walletRequest.findMany({ where: { userId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20 }),
  ]);
  // staff identities are not the member's business
  const body: WalletView = { ...user, summary, transactions: transactions.map((t) => toTx(t, null)), requests: requests.map(toRequest) };
  res.json(body);
});

walletRouter.post("/wallet/requests", rateLimit(20, 60_000), async (req, res) => {
  const id = requireUser(req);
  res.status(201).json(toRequest(await createRequest(id, parse(walletRequestSchema, req.body))));
});
