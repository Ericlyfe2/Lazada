import { parseScaledRate } from "@lazaada/shared";
import { env } from "../../config/env.js";

/** Currencies a supplier may quote in (besides US dollars, which needs no conversion). */
export const FOREIGN_CURRENCIES = ["GBP", "GHS", "EUR", "CNY"] as const;
export type ForeignCurrency = (typeof FOREIGN_CURRENCIES)[number];

/**
 * Expects a JSON body shaped { rates: { GBP: 0.79, GHS: 12.2, EUR: 0.92, CNY: 7.2 } }: units of each currency per 1 US dollar.
 * Rates are read from the raw response text so no float is ever involved.
 */
export async function fetchProviderRates(): Promise<Partial<Record<ForeignCurrency, bigint>>> {
  if (!env.FX_PROVIDER_URL) return {};
  const url = new URL(env.FX_PROVIDER_URL);
  url.searchParams.set("base", "USD");
  url.searchParams.set("symbols", FOREIGN_CURRENCIES.join(","));
  if (env.FX_PROVIDER_KEY) url.searchParams.set("access_key", env.FX_PROVIDER_KEY);
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`FX provider responded ${res.status}`);
  const text = await res.text();
  const out: Partial<Record<ForeignCurrency, bigint>> = {};
  for (const code of FOREIGN_CURRENCIES) {
    const m = new RegExp(`"${code}"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`).exec(text);
    if (m?.[1]) out[code] = parseScaledRate(m[1]);
  }
  return out;
}
