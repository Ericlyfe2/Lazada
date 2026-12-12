import { BASE_CURRENCY } from "@lazaada/shared";
import { ceilDiv } from "./money.js";

/**
 * The pricing engine. Everything is integer arithmetic in US cents (1/100 dollar); the exchange rate is an integer
 * scaled by 1e8 (US dollars per one unit of the supplier currency). Rounding always goes UP, so a rounded price never
 * pushes the margin below what the rule asked for. Markup (a percentage of landed cost) and gross margin (profit as
 * a percentage of the selling price) are different numbers and are kept apart: `markupBps` raises the price,
 * `minMarginBps` is a floor checked against the final price.
 */
export interface PricingRule {
  markupBps: number;
  fixedMarkupMinor: number;
  minProfitMinor: number;
  minMarginBps: number;
  /** Default shipping per unit in US cents, used only when no real quote exists. */
  defaultShippingMinor: number;
  /** Customs and import charges as a share of (cost + shipping). An estimate, labelled as one. */
  customsBps: number;
  /** Payment or handling costs as a share of landed cost before fees. */
  otherFeeBps: number;
  fixedFeeMinor: number;
  /** Round the retail price UP to a multiple of this many cents (100 = whole dollar, 5 = nickel). 0/1 = no rounding. */
  roundToMinor: number;
  minRetailMinor: number | null;
  maxRetailMinor: number | null;
  /** An exchange rate older than this is refused. */
  maxFxAgeHours: number;
}

export const DEFAULT_RULE: PricingRule = {
  markupBps: 3000,
  fixedMarkupMinor: 0,
  minProfitMinor: 100,
  minMarginBps: 1500,
  defaultShippingMinor: 0,
  customsBps: 0,
  otherFeeBps: 0,
  fixedFeeMinor: 0,
  roundToMinor: 1,
  minRetailMinor: null,
  maxRetailMinor: null,
  maxFxAgeHours: 48,
};

export type PriceOutcome = "OK" | "BELOW_MARGIN" | "NO_FX" | "STALE_FX" | "INVALID";

export interface PriceInput {
  costMinor: bigint; // in the supplier currency, 1/100
  currency: string;
  /** US dollars per 1 unit of `currency` x 1e8. Must be 1e8 for USD itself. */
  fxScaled: bigint | null;
  fxAt: Date | null;
  shippingMinor?: bigint | null; // real quoted shipping per unit, in US cents, when known
  now: Date;
}

export interface PriceResult {
  outcome: PriceOutcome;
  costBaseMinor: bigint;
  shippingMinor: bigint;
  shippingIsEstimate: boolean;
  customsMinor: bigint;
  feesMinor: bigint;
  landedMinor: bigint;
  retailMinor: bigint | null;
  profitMinor: bigint | null;
  /** Gross margin: profit / retail price, in basis points (floored). */
  marginBps: number | null;
  /** Markup actually applied on landed cost, in basis points (floored). */
  markupBps: number | null;
  fxScaled: bigint | null;
  fxAt: Date | null;
}

const RATE = 100_000_000n;
const B = (n: number): bigint => BigInt(Math.trunc(n));

export function priceOffer(input: PriceInput, rule: PricingRule): PriceResult {
  const empty: PriceResult = {
    outcome: "INVALID", costBaseMinor: 0n, shippingMinor: 0n, shippingIsEstimate: false, customsMinor: 0n, feesMinor: 0n, landedMinor: 0n,
    retailMinor: null, profitMinor: null, marginBps: null, markupBps: null, fxScaled: input.fxScaled, fxAt: input.fxAt,
  };
  if (input.costMinor <= 0n) return empty;

  let fx: bigint;
  if (input.currency === BASE_CURRENCY) fx = RATE;
  else {
    if (input.fxScaled === null || input.fxAt === null || input.fxScaled <= 0n) return { ...empty, outcome: "NO_FX" };
    if (input.now.getTime() - input.fxAt.getTime() > rule.maxFxAgeHours * 3_600_000) return { ...empty, outcome: "STALE_FX" };
    fx = input.fxScaled;
  }

  const costBase = ceilDiv(input.costMinor * fx, RATE);
  const quoted = input.shippingMinor ?? null;
  const shipping = quoted !== null ? quoted : B(rule.defaultShippingMinor);
  const customs = ceilDiv((costBase + shipping) * B(rule.customsBps), 10_000n);
  const base = costBase + shipping + customs + B(rule.fixedFeeMinor);
  const fees = ceilDiv(base * B(rule.otherFeeBps), 10_000n);
  const landed = base + fees;

  let profit = ceilDiv(landed * B(rule.markupBps), 10_000n) + B(rule.fixedMarkupMinor);
  if (profit < B(rule.minProfitMinor)) profit = B(rule.minProfitMinor);
  let price = landed + profit;

  // enforce the gross-margin floor: profit/price >= minMargin  <=>  price >= landed / (1 - minMargin)
  if (rule.minMarginBps > 0 && rule.minMarginBps < 10_000) {
    const floor = ceilDiv(landed * 10_000n, 10_000n - B(rule.minMarginBps));
    if (price < floor) price = floor;
  }
  if (rule.roundToMinor > 1) price = ceilDiv(price, B(rule.roundToMinor)) * B(rule.roundToMinor);
  if (rule.minRetailMinor !== null && price < B(rule.minRetailMinor)) price = B(rule.minRetailMinor);
  let capped = false;
  if (rule.maxRetailMinor !== null && price > B(rule.maxRetailMinor)) {
    price = B(rule.maxRetailMinor);
    capped = true;
  }

  const realProfit = price - landed;
  const marginBps = price > 0n ? Number((realProfit * 10_000n) / price) : null;
  const markupBps = landed > 0n ? Number((realProfit * 10_000n) / landed) : null;
  const below = realProfit <= 0n || (rule.minMarginBps > 0 && marginBps !== null && marginBps < rule.minMarginBps) || realProfit < B(rule.minProfitMinor);
  void capped;
  return {
    outcome: below ? "BELOW_MARGIN" : "OK",
    costBaseMinor: costBase,
    shippingMinor: shipping,
    shippingIsEstimate: quoted === null,
    customsMinor: customs,
    feesMinor: fees,
    landedMinor: landed,
    retailMinor: price,
    profitMinor: realProfit,
    marginBps,
    markupBps,
    fxScaled: fx,
    fxAt: input.currency === BASE_CURRENCY ? input.now : input.fxAt,
  };
}

/** A supplier-price change is "significant" when it moves the retail price by at least this many basis points. */
export function priceMovedBps(oldMinor: bigint, newMinor: bigint): number {
  if (oldMinor <= 0n) return 10_000;
  const d = newMinor > oldMinor ? newMinor - oldMinor : oldMinor - newMinor;
  return Number((d * 10_000n) / oldMinor);
}
