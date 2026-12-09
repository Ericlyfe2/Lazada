import type { SourcingSettings } from "./settings.js";

/**
 * How many units of a supplier variant Lazaada may sell right now. Unknown stock, stale stock and anything inside the
 * safety buffer count as zero: it is better to show "sold out" than to take money for something that may not exist.
 */
export function sellableStock(stock: number | null, stockAt: Date | null, now: Date, s: Pick<SourcingSettings, "stockFreshHours" | "stockBuffer">): number {
  if (stock === null || stockAt === null) return 0;
  if (now.getTime() - stockAt.getTime() > s.stockFreshHours * 3_600_000) return 0;
  return Math.max(0, stock - Math.max(0, s.stockBuffer));
}
