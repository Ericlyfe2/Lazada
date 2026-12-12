import { EXPONENT, LOCALE, BASE_CURRENCY, type CurrencyCode } from "./currency.js";

export const RATE_SCALE = 100_000_000n; // 1e8

/** Money object returned for every amount in every API response. */
export interface Money {
  baseMinor: number;
  baseCurrency: CurrencyCode;
  displayMinor: number;
  displayCurrency: CurrencyCode;
  formatted: string;
  rate: string;
  rateAsOf: string;
}

export interface RateContext {
  code: CurrencyCode;
  rateScaled: bigint; // target units per 1 base unit (US dollar), x 1e8
  fetchedAt: Date;
}

/**
 * The ONLY place money is multiplied. Rounds half away from zero.
 */
export function convertMinor(baseMinor: bigint, rateScaled: bigint): bigint {
  const product = baseMinor * rateScaled;
  const half = RATE_SCALE / 2n;
  return product >= 0n ? (product + half) / RATE_SCALE : (product - half) / RATE_SCALE;
}

/** Decimal string of a minor-unit amount, exact (no floats). e.g. 4550n,2 -> "45.50" */
export function minorToDecimalString(minor: bigint, exponent: number): string {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(exponent + 1, "0");
  const whole = digits.slice(0, digits.length - exponent);
  const frac = digits.slice(digits.length - exponent);
  return `${negative ? "-" : ""}${whole}${exponent > 0 ? "." + frac : ""}`;
}

export function formatMinor(minor: bigint, currency: CurrencyCode): string {
  const exp = EXPONENT[currency];
  // Intl accepts exact decimal strings, so no float ever enters the path.
  return new Intl.NumberFormat(LOCALE[currency], {
    style: "currency",
    currency,
    minimumFractionDigits: exp,
    maximumFractionDigits: exp,
  }).format(minorToDecimalString(minor, exp) as unknown as number);
}

/** "0.0818" from 8_180_000n; trailing zeros trimmed, at least 1 decimal. */
export function formatRate(rateScaled: bigint): string {
  const s = minorToDecimalString(rateScaled, 8).replace(/0+$/, "");
  return s.endsWith(".") ? s + "0" : s;
}

export function toMoney(baseMinor: bigint, ctx: RateContext): Money {
  const displayMinor = ctx.code === BASE_CURRENCY ? baseMinor : convertMinor(baseMinor, ctx.rateScaled);
  return toMoneyWith(baseMinor, displayMinor, ctx);
}

/** Builds a Money from an already-converted display amount (formatting only, no multiplication). */
export function toMoneyWith(baseMinor: bigint, displayMinor: bigint, ctx: RateContext): Money {
  return {
    baseMinor: Number(baseMinor),
    baseCurrency: BASE_CURRENCY,
    displayMinor: Number(displayMinor),
    displayCurrency: ctx.code,
    formatted: formatMinor(displayMinor, ctx.code),
    rate: formatRate(ctx.code === BASE_CURRENCY ? RATE_SCALE : ctx.rateScaled),
    rateAsOf: ctx.fetchedAt.toISOString(),
  };
}

export interface ConvertedCart {
  total: bigint;
  lines: bigint[];
}

/**
 * Converts the TOTAL once, then spreads the rounding remainder one minor unit
 * at a time over the largest lines so displayed lines always sum to the total.
 * Input lines are line totals (unit price x qty) in base minor units.
 */
export function convertCart(lineBaseMinor: readonly bigint[], rateScaled: bigint): ConvertedCart {
  const baseTotal = lineBaseMinor.reduce((a, b) => a + b, 0n);
  const total = convertMinor(baseTotal, rateScaled);
  const lines = lineBaseMinor.map((l) => convertMinor(l, rateScaled));
  let remainder = total - lines.reduce((a, b) => a + b, 0n);
  if (lines.length === 0 || remainder === 0n) return { total, lines };

  const order = lineBaseMinor
    .map((v, i) => ({ v, i }))
    .sort((a, b) => (a.v === b.v ? a.i - b.i : a.v > b.v ? -1 : 1));
  const step = remainder > 0n ? 1n : -1n;
  for (let k = 0; remainder !== 0n; k = (k + 1) % order.length) {
    const target = order[k];
    if (!target) break;
    lines[target.i] = (lines[target.i] ?? 0n) + step;
    remainder -= step;
  }
  return { total, lines };
}

/** Parses a decimal rate string like "0.0818" into a 1e8-scaled bigint, rounding half up at the 9th digit. */
export function parseScaledRate(input: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(input)) throw new Error(`Invalid rate: ${input}`);
  const [whole = "0", frac = ""] = input.split(".");
  const padded = (frac + "000000000").slice(0, 9);
  const scaled = BigInt(whole) * RATE_SCALE + BigInt(padded.slice(0, 8));
  return Number(padded[8]) >= 5 ? scaled + 1n : scaled;
}

/** Context for the base currency: identity conversion. */
export function baseContext(fetchedAt: Date): RateContext {
  return { code: BASE_CURRENCY, rateScaled: RATE_SCALE, fetchedAt };
}

/**
 * Exact decimal string -> minor units, e.g. "45.50" USD -> 4550n. Rejects more
 * fractional digits than the currency exponent instead of rounding silently.
 */
export function decimalToMinor(input: string, currency: CurrencyCode): bigint {
  const exp = EXPONENT[currency];
  const m = /^(\d+)(?:\.(\d+))?$/.exec(input.trim());
  if (!m) throw new Error(`Invalid amount: ${input}`);
  const frac = m[2] ?? "";
  if (frac.length > exp) throw new Error(`Too many decimal places for ${currency}`);
  return BigInt(m[1] ?? "0") * 10n ** BigInt(exp) + BigInt(frac.padEnd(exp, "0") || "0");
}
