import { Router } from "express";
import { Prisma } from "@prisma/client";
import { reviewCreateSchema, type WishlistPayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { cardInclude, isOnSale, ON_SALE, toCard } from "../products/mapper.js";

export const wishlistRouter = Router();

wishlistRouter.get("/wishlist", async (req, res) => {
  const rows = await prisma.wishlistItem.findMany({
    where: { userId: requireUser(req) },
    orderBy: { createdAt: "desc" },
    include: { product: { include: { ...cardInclude, variants: { where: { stock: { gt: 0 } }, take: 1, select: { id: true } } } } },
  });
  // A product that stopped being sold stays on the list, marked, so it does not vanish without a word.
  const body: WishlistPayload = {
    items: rows.map((r) => ({ ...toCard(r.product, req.currency), availability: !isOnSale(r.product) ? "UNAVAILABLE" : r.product.variants.length === 0 ? "OUT_OF_STOCK" : "OK" })),
    rateStale: req.currency.stale,
  };
  res.json(body);
});

/** Which products carry a filled heart. Small enough for every product list to ask for. */
wishlistRouter.get("/wishlist/ids", async (req, res) => {
  const rows = await prisma.wishlistItem.findMany({ where: { userId: requireUser(req) }, orderBy: { createdAt: "desc" }, select: { productId: true } });
  res.json({ ids: rows.map((r) => r.productId) });
});

wishlistRouter.post("/wishlist/:productId", async (req, res) => {
  const userId = requireUser(req);
  const productId = param(req, "productId");
  if (!(await prisma.product.findFirst({ where: { id: productId, ...ON_SALE }, select: { id: true } }))) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  }
  // skipDuplicates: saving it twice at the same moment is one row, not an error
  await prisma.wishlistItem.createMany({ data: [{ userId, productId }], skipDuplicates: true });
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
  // The unique index decides, so two reviews sent at once cannot both be saved.
  const review = await prisma.review.create({ data: { ...body, userId } }).catch((e: unknown) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError(409, "REVIEW_EXISTS", "You already reviewed this product");
    throw e;
  });
  const agg = await prisma.review.aggregate({ where: { productId: body.productId }, _avg: { rating: true } });
  await prisma.product.update({
    where: { id: body.productId },
    data: { rating: Math.round((agg._avg.rating ?? 0) * 10) / 10 },
  });
  await bumpFeedVersion();
  res.status(201).json({ id: review.id });
});
