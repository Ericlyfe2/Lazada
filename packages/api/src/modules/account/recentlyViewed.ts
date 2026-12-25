import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { cardInclude, ON_SALE, type CardRow } from "../products/mapper.js";

/** Enough for a long browsing session. Older entries are removed as new ones arrive. */
const KEEP = 50;
const SHOW = 24;

/** Records that this customer opened this product now. */
export async function recordView(userId: string, productId: string): Promise<void> {
  if (!(await prisma.product.findFirst({ where: { id: productId, ...ON_SALE }, select: { id: true } }))) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  }
  // One statement, so the same product opened in two tabs at once is one row and not an error.
  await prisma.$executeRaw`
    INSERT INTO recently_viewed (user_id, product_id, viewed_at) VALUES (${userId}, ${productId}, ${new Date()})
    ON CONFLICT (user_id, product_id) DO UPDATE SET viewed_at = EXCLUDED.viewed_at`;
  await prisma.$executeRaw`
    DELETE FROM recently_viewed WHERE user_id = ${userId} AND product_id IN (
      SELECT product_id FROM recently_viewed WHERE user_id = ${userId} ORDER BY viewed_at DESC, product_id OFFSET ${KEEP})`;
}

/** What this customer opened, newest first. A product that is no longer sold is left out until it is sold again. */
export async function recentViews(userId: string): Promise<CardRow[]> {
  const rows = await prisma.recentlyViewed.findMany({
    where: { userId, product: ON_SALE },
    orderBy: [{ viewedAt: "desc" }, { productId: "asc" }],
    take: SHOW,
    include: { product: { include: cardInclude } },
  });
  return rows.map((r) => r.product);
}
