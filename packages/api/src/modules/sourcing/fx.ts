import { BASE_CURRENCY, parseScaledRate } from "@lazaada/shared";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { ceilDiv, isSupplierCurrency } from "./money.js";

export interface FxQuote { scaled: bigint; at: Date; source: string }
const RATE = 100_000_000n;
/** Plausible US dollars per one unit, scaled 1e8: [low, high]. Wide bands: they catch a typo, not a market move. */
const PLAUSIBLE: Record<string, [bigint, bigint]> = {
  EUR: [50_000_000n, 200_000_000n], GBP: [60_000_000n, 250_000_000n], CNY: [5_000_000n, 40_000_000n], GHS: [2_000_000n, 30_000_000n],
};

/**
 * US dollars per one unit of `currency`, scaled 1e8, with where it came from and when. This is the engine that turns a
 * supplier's cost into dollars. Manual entries and the storefront's own rate ledger (GBP and GHS, stored as units per
 * US dollar) are both considered and the newest wins. The ledger rate is inverted rounding UP, so a converted cost is
 * never understated. Returns null when no rate exists at all.
 */
export async function getFx(currency: string): Promise<FxQuote | null> {
  if (currency === BASE_CURRENCY) return { scaled: RATE, at: new Date(), source: "base currency" };
  const manual = await prisma.supplierFxRate.findFirst({ where: { currency }, orderBy: [{ fetchedAt: "desc" }, { id: "desc" }] });
  let derived: FxQuote | null = null;
  if (currency === "GHS" || currency === "GBP") {
    const row = await prisma.fxRate.findFirst({ where: { base: BASE_CURRENCY, quote: currency }, orderBy: [{ fetchedAt: "desc" }, { id: "desc" }] });
    if (row && row.rateScaled > 0n) derived = { scaled: ceilDiv(RATE * RATE, row.rateScaled), at: row.fetchedAt, source: `storefront rates (${row.source})` };
  }
  const m: FxQuote | null = manual ? { scaled: manual.rateScaled, at: manual.fetchedAt, source: manual.source } : null;
  if (m && derived) return m.at >= derived.at ? m : derived;
  return m ?? derived;
}

export async function setManualFx(currency: string, usdPerUnit: string, source: string): Promise<FxQuote> {
  if (!isSupplierCurrency(currency) || currency === BASE_CURRENCY) throw new AppError(400, "CURRENCY_UNSUPPORTED", "Choose EUR, GBP, CNY or GHS");
  let scaled: bigint;
  try { scaled = parseScaledRate(usdPerUnit.trim()); } catch { throw new AppError(400, "RATE_INVALID", "Enter the rate as a plain decimal, for example 1.08"); }
  const [lo, hi] = PLAUSIBLE[currency] ?? [1_000_000n, 1_000_000_000n];
  if (scaled < lo || scaled > hi) {
    const show = (v: bigint): string => (Number(v) / 1e8).toString();
    throw new AppError(400, "RATE_IMPLAUSIBLE", `That rate looks wrong. Enter US dollars per one ${currency}, between ${show(lo)} and ${show(hi)}.`);
  }
  const row = await prisma.supplierFxRate.create({ data: { currency, rateScaled: scaled, source: source.trim().slice(0, 120) || "manual" } });
  return { scaled, at: row.fetchedAt, source: row.source };
}
