import cron from "node-cron";
import { fetchProviderRates } from "../modules/currency/provider.js";
import { recordRate } from "../modules/currency/service.js";

export async function fetchRatesOnce(): Promise<void> {
  try {
    const rates = await fetchProviderRates();
    for (const [code, scaled] of Object.entries(rates)) {
      if (scaled !== undefined && (code === "USD" || code === "GBP")) await recordRate(code, scaled, "provider");
    }
  } catch (err) {
    // Provider down: keep serving the newest stored rate; staleness is flagged after 24h.
    console.warn("[fx] fetch failed:", err instanceof Error ? err.message : err);
  }
}

export function scheduleRateJob(): void {
  cron.schedule("0 * * * *", () => void fetchRatesOnce());
}
