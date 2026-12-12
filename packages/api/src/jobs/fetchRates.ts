import cron from "node-cron";
import { RATE_SCALE } from "@lazaada/shared";
import { prisma } from "../db/prisma.js";
import { fetchProviderRates } from "../modules/currency/provider.js";
import { recordRate } from "../modules/currency/service.js";

/**
 * Pulls today's rates (foreign units per US dollar) and files them where they are used: the storefront ledger (GBP, GHS)
 * and the supplier price list (USD per one unit, rounded UP so a converted supplier cost is never understated).
 */
export async function fetchRatesOnce(): Promise<void> {
  try {
    const rates = await fetchProviderRates();
    for (const [code, scaled] of Object.entries(rates)) {
      if (scaled === undefined || scaled <= 0n) continue;
      if (code === "GBP" || code === "GHS") await recordRate(code, scaled, "provider");
      const usdPerUnit = (RATE_SCALE * RATE_SCALE + scaled - 1n) / scaled;
      await prisma.supplierFxRate.create({ data: { currency: code, rateScaled: usdPerUnit, source: "provider" } });
    }
  } catch (err) {
    // Provider down: keep serving the newest stored rate; staleness is flagged after 24h.
    console.warn("[fx] fetch failed:", err instanceof Error ? err.message : err);
  }
}

export function scheduleRateJob(): void {
  cron.schedule("0 * * * *", () => void fetchRatesOnce());
}
