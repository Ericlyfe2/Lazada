/** The signed-in customer's own lists. Whose they are always comes from the session; nothing here reads a user id from the request. */
import { Router } from "express";
import { recentlyViewedSchema, returnRequestSchema, type AccountSummary, type MyReviewsPayload, type RewardsPayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { param, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { toTx, walletSummary } from "../members/wallet.js";
import { ORDER_VIEW_WHERE } from "../orders/views.js";
import { toCard } from "../products/mapper.js";
import { recentViews, recordView } from "./recentlyViewed.js";
import { myReturns, openReturnCount, requestReturn } from "./returns.js";
import { pendingReviews, writtenReviews } from "./reviews.js";
import { vouchersFor } from "../vouchers/service.js";

export const accountRouter = Router();

/** The numbers beside the Account page's shortcuts. */
accountRouter.get("/me/account-summary", async (req, res) => {
  const userId = requireUser(req);
  const count = (view: "to_pay" | "processing" | "shipped") => prisma.order.count({ where: { userId, ...ORDER_VIEW_WHERE[view] } });
  const [toPay, processing, shipped, toReview, returns, wallet, shop, vouchers] = await Promise.all([
    count("to_pay"), count("processing"), count("shipped"), pendingReviews(userId), openReturnCount(userId),
    walletSummary(userId), prisma.seller.findUnique({ where: { ownerId: userId }, select: { name: true, status: true } }),
    vouchersFor(userId, req.currency),
  ]);
  const body: AccountSummary = {
    orders: { toPay, processing, shipped, toReview: toReview.length, returns },
    wallet: { balanceMinor: wallet.balanceMinor, promoMinor: wallet.promoMinor },
    vouchers: { ready: vouchers.filter((v) => v.state === "READY").length, open: vouchers.filter((v) => v.state === "OPEN").length },
    shop,
  };
  res.json(body);
});

accountRouter.get("/me/recently-viewed", async (req, res) => {
  const rows = await recentViews(requireUser(req));
  res.json({ items: rows.map((r) => toCard(r, req.currency)), rateStale: req.currency.stale });
});

accountRouter.post("/me/recently-viewed", rateLimit(120, 60_000), async (req, res) => {
  const userId = requireUser(req);
  await recordView(userId, parse(recentlyViewedSchema, req.body).productId);
  res.status(204).end();
});

accountRouter.delete("/me/recently-viewed", async (req, res) => {
  await prisma.recentlyViewed.deleteMany({ where: { userId: requireUser(req) } });
  res.status(204).end();
});

accountRouter.get("/me/reviews", async (req, res) => {
  const userId = requireUser(req);
  const [pending, written] = await Promise.all([pendingReviews(userId), writtenReviews(userId)]);
  const body: MyReviewsPayload = { pending, written };
  res.json(body);
});

accountRouter.get("/me/rewards", async (req, res) => {
  const userId = requireUser(req);
  const [wallet, rows] = await Promise.all([
    walletSummary(userId),
    prisma.walletTransaction.findMany({ where: { userId, kind: { in: ["PROMO_CREDIT", "PROMO_DEBIT"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
  ]);
  const body: RewardsPayload = { promoMinor: wallet.promoMinor, items: rows.map((r) => toTx(r, null)) };
  res.json(body);
});

accountRouter.get("/me/returns", async (req, res) => {
  res.json(await myReturns(requireUser(req)));
});

accountRouter.post("/orders/:id/return-request", rateLimit(8, 60_000), async (req, res) => {
  const userId = requireUser(req);
  res.status(201).json(await requestReturn(userId, param(req, "id"), parse(returnRequestSchema, req.body)));
});
