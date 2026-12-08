import { Router } from "express";
import { reviewCreateSchema } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { cardInclude, toCard } from "../products/mapper.js";

export const wishlistRouter = Router();

wishlistRouter.get("/wishlist", async (req, res) => {
  const rows = await prisma.wishlistItem.findMany({
    where: { userId: requireUser(req) },
    orderBy: { createdAt: "desc" },
    include: { product: { include: cardInclude } },
  });
  res.json({ items: rows.map((r) => toCard(r.product, req.currency)), rateStale: req.currency.stale });
});

wishlistRouter.post("/wishlist/:productId", async (req, res) => {
  const userId = requireUser(req);
  const productId = param(req, "productId");
  if (!(await prisma.product.findUnique({ where: { id: productId }, select: { id: true } }))) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  }
  await prisma.wishlistItem.upsert({
    where: { userId_productId: { userId, productId } },
    update: {},
    create: { userId, productId },
  });
  res.status(201).json({ ok: true });
});

wishlistRouter.delete("/wishlist/:productId", async (req, res) => {
  await prisma.wishlistItem.deleteMany({ where: { userId: requireUser(req), productId: param(req, "productId") } });
  res.status(204).end();
});

wishlistRouter.post("/reviews", async (req, res) => {
  const userId = requireUser(req);
  const body = parse(reviewCreateSchema, req.body);
  if (!(await prisma.product.findUnique({ where: { id: body.productId }, select: { id: true } }))) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  }
  // Only buyers may review: the shipment carrying this product, from its seller, must be delivered.
  const bought = await prisma.orderItem.findMany({
    where: { productId: body.productId, order: { userId } },
    select: { sellerId: true, order: { select: { shipments: { where: { status: "DELIVERED" }, select: { sellerId: true } } } } },
  });
  if (!bought.some((item) => item.order.shipments.some((s) => s.sellerId === item.sellerId))) {
    throw new AppError(403, "NOT_PURCHASED", "You can review a product after it has been delivered to you.");
  }
  if(await prisma.review.findUnique({ where: { productId_userId: { productId: body.productId, userId } } })) {
    throw new AppError(409, "REVIEW_EXISTS", "You already reviewed this product");
  }
  const review = await prisma.review.create({ data: { ...body, userId } });
  const agg = await prisma.review.aggregate({ where: { productId: body.productId }, _avg: { rating: true } });
  await prisma.product.update({
    where: { id: body.productId },
    data: { rating: Math.round((agg._avg.rating ?? 0) * 10) / 10 },
  });
  await bumpFeedVersion();
  res.status(201).json({ id: review.id });
});
