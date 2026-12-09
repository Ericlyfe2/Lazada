import { parseScaledRate } from "@lazaada/shared";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { ceilDiv, isSupplierCurrency } from "./money.js";

export interface FxQuote { scaled: bigint; at: Date; source: string }
const RATE = 100_000_000n;
/** Plausible GHS per one unit, whole numbers: [low, high]. */
const PLAUSIBLE: Record<string, [bigint, bigint]> = { USD: [3n, 60n], EUR: [3n, 70n], GBP: [4n, 80n], CNY: [1n, 12n] };

/**
 * GHS per one unit of `currency`, scaled 1e8, with where it came from and when. Manual entries and the storefront's
 * own rate ledger (USD, GBP, stored as foreign-per-GHS) are both considered and the newest wins. The storefront rate
 * is inverted rounding UP, so a converted cost is never understated. Returns null when no rate exists at all.
 */
export async function getFx(currency: string): Promise<FxQuote | null> {
  if (currency === "GHS") return { scaled: RATE, at: new Date(), source: "base currency" };
  const manual = await prisma.supplierFxRate.findFirst({ where: { currency }, orderBy: [{ fetchedAt: "desc" }, { id: "desc" }] });
  let derived: FxQuote | null = null;
  if (currency === "USD" || currency === "GBP") {
    const row = await prisma.fxRate.findFirst({ where: { base: "GHS", quote: currency }, orderBy: [{ fetchedAt: "desc" }, { id: "desc" }] });
    if (row && row.rateScaled > 0n) derived = { scaled: ceilDiv(RATE * RATE, row.rateScaled), at: row.fetchedAt, source: `storefront rates (${row.source})` };
  }
  const m: FxQuote | null = manual ? { scaled: manual.rateScaled, at: manual.fetchedAt, source: manual.source } : null;
  if (m && derived) return m.at >= derived.at ? m : derived;
  return m ?? derived;
}

export async function setManualFx(currency: string, ghsPerUnit: string, source: string): Promise<FxQuote> {
  if (!isSupplierCurrency(currency) || currency === "GHS") throw new AppError(400, "CURRENCY_UNSUPPORTED", "Choose USD, EUR, GBP or CNY");
  let scaled: bigint;
  try { scaled = parseScaledRate(ghsPerUnit.trim()); } catch { throw new AppError(400, "RATE_INVALID", "Enter the rate as a plain decimal, for example 15.4"); }
  // Wide per-currency sanity bands: they catch a typo (0.15 for 15, or a rate quoted the wrong way round), not a market move.
  const [lo, hi] = PLAUSIBLE[currency] ?? [1n, 100n];
  if (scaled < lo * RATE || scaled > hi * RATE) throw new AppError(400, "RATE_IMPLAUSIBLE", `That rate looks wrong. Enter GHS per one ${currency}, between ${lo} and ${hi}.`);
  const row = await prisma.supplierFxRate.create({ data: { currency, rateScaled: scaled, source: source.trim().slice(0, 120) || "manual" } });
  return { scaled, at: row.fetchedAt, source: row.source };
}
