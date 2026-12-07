import { parseScaledRate, type CurrencyCode } from "@lazaada/shared";
import { env } from "../../config/env.js";

/**
 * Expects a JSON body shaped { rates: { USD: 0.0818, GBP: 0.0646 } } for base GHS.
 * Rates are read from the raw response text so no float is ever involved.
 */
export async function fetchProviderRates(): Promise<Partial<Record<CurrencyCode, bigint>>> {
  if (!env.FX_PROVIDER_URL) return {};
  const url = new URL(env.FX_PROVIDER_URL);
  url.searchParams.set("base", "GHS");
  url.searchParams.set("symbols", "USD,GBP");
  if (env.FX_PROVIDER_KEY) url.searchParams.set("access_key", env.FX_PROVIDER_KEY);
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`FX provider responded ${res.status}`);
  const text = await res.text();
  const out: Partial<Record<CurrencyCode, bigint>> = {};
  for (const code of ["USD", "GBP"] as const) {
    const m = new RegExp(`"${code}"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)`).exec(text);
    if (m?.[1]) out[code] = parseScaledRate(m[1]);
  }
  return out;
}
