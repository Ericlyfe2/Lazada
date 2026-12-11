import { prisma } from "../../db/prisma.js";

/**
 * Product ids ranked by units on real orders (cancelled and returned orders do not count). `products.sold_count` is
 * not used: demo data fills it with made-up numbers.
 */
export async function bestSellers(limit: number, opts: { sinceDays?: number; ghanaOnly?: boolean } = {}): Promise<string[]> {
  const since = new Date(Date.now() - (opts.sinceDays ?? 3650) * 86_400_000);
  const rows = await prisma.orderItem.groupBy({
    by: ["productId"],
    where: { order: { placedAt: { gte: since }, status: { notIn: ["CANCELLED", "RETURNED"] } } },
    _sum: { qty: true },
    orderBy: [{ _sum: { qty: "desc" } }, { productId: "asc" }],
    take: limit,
  });
  return rows.map((r) => r.productId);
}
