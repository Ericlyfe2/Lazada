import {
  BASE_CURRENCY,
  RATE_SCALE,
  baseContext,
  type CurrencyCode,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { cacheDel, cacheGet, cacheSet } from "../../db/redis.js";
import type { CurrencyContext } from "../../types.js";

const STALE_AFTER_MS = 36 * 60 * 60 * 1000; // daily cron on Hobby: allow one missed run before flagging
const CACHE_TTL_SECONDS = 90 * 60;
const key = (code: CurrencyCode) => `fx:${BASE_CURRENCY}:${code}`;

interface Stored {
  rateScaled: bigint;
  fetchedAt: Date;
}

async function loadRate(code: CurrencyCode): Promise<Stored | null> {
  const cached = await cacheGet(key(code));
  if (cached) {
    const [scaled, iso] = cached.split("|");
    if (scaled && iso) return { rateScaled: BigInt(scaled), fetchedAt: new Date(iso) };
  }
  const row = await prisma.fxRate.findFirst({
    where: { base: BASE_CURRENCY, quote: code },
    orderBy: [{ fetchedAt: "desc" }, { id: "desc" }], // the newest row wins even when two share a moment
  });
  if (!row) return null;
  await cacheSet(key(code), `${row.rateScaled}|${row.fetchedAt.toISOString()}`, CACHE_TTL_SECONDS);
  return { rateScaled: row.rateScaled, fetchedAt: row.fetchedAt };
}

/**
 * cache -> newest fx_rates row. If neither exists we serve the base currency
 * rather than guessing: a wrong price is worse than the base one.
 */
export async function resolveContext(code: CurrencyCode): Promise<CurrencyContext> {
  const now = new Date();
  if (code === BASE_CURRENCY) return { ...baseContext(now), stale: false };
  const rate = await loadRate(code);
  if (!rate) return { ...baseContext(now), stale: false };
  return {
    code,
    rateScaled: rate.rateScaled,
    fetchedAt: rate.fetchedAt,
    stale: now.getTime() - rate.fetchedAt.getTime() > STALE_AFTER_MS,
  };
}

/** Appends to the ledger (never updates) and refreshes the cache. */
export async function recordRate(
  quote: CurrencyCode,
  rateScaled: bigint,
  source: string,
  fetchedAt: Date = new Date(),
): Promise<void> {
  if (rateScaled <= 0n || rateScaled === RATE_SCALE * 0n) throw new Error("Rate must be positive");
  await prisma.fxRate.create({ data: { base: BASE_CURRENCY, quote, rateScaled, source, fetchedAt } });
  await cacheSet(key(quote), `${rateScaled}|${fetchedAt.toISOString()}`, CACHE_TTL_SECONDS);
}

export async function clearRateCache(code: CurrencyCode): Promise<void> {
  await cacheDel(key(code));
}
