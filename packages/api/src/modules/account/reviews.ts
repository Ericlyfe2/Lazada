import type { MyReviewsPayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { isOnSale, linkInclude, ON_SALE, photoOf } from "../products/mapper.js";

/** Products delivered to this customer, still sold, that they have not reviewed. Each product once, latest order first. */
export async function pendingReviews(userId: string): Promise<MyReviewsPayload["pending"]> {
  const items = await prisma.orderItem.findMany({
    where: { order: { userId, shipments: { some: { status: "DELIVERED" } } }, product: { ...ON_SALE, reviews: { none: { userId } } } },
    orderBy: { order: { placedAt: "desc" } },
    include: { product: { select: { slug: true, title: true, ...linkInclude } }, order: { select: { id: true, placedAt: true, shipments: { where: { status: "DELIVERED" }, select: { sellerId: true } } } } },
  });
  const out = new Map<string, MyReviewsPayload["pending"][number]>();
  for (const i of items) {
    // the same rule POST /reviews applies: the parcel from this product's own shop has arrived
    if (out.has(i.productId) || !i.order.shipments.some((s) => s.sellerId === i.sellerId)) continue;
    out.set(i.productId, { productId: i.productId, slug: i.product.slug, title: i.product.title, imageUrl: photoOf(i.product), orderId: i.order.id, orderedAt: i.order.placedAt.toISOString() });
  }
  return [...out.values()];
}

export async function writtenReviews(userId: string): Promise<MyReviewsPayload["written"]> {
  const rows = await prisma.review.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { product: { select: { slug: true, title: true, ...linkInclude } } },
  });
  return rows.map((r) => ({
    id: r.id, productId: r.productId, slug: isOnSale(r.product) ? r.product.slug : null, title: r.product.title, imageUrl: photoOf(r.product),
    rating: r.rating, body: r.body, createdAt: r.createdAt.toISOString(),
  }));
}
