/**
 * Selling-price arithmetic for products whose cost the shop owner tracks. Integers only (US cents, rates in basis
 * points, exchange rates scaled 1e8), so the API and the admin preview can never disagree. Rounding goes up, so a
 * rounded price never earns less than asked. Margin and markup are different things:
 *   margin = profit / selling price      markup = profit / landed cost
 */
export const PRICE_METHODS = ["MARGIN", "MARKUP", "PROFIT"] as const;
export type PriceMethod = (typeof PRICE_METHODS)[number];

export interface LandedInputs {
  /** What the supplier charges, in 1/100 of their currency. Null until a real cost is known. */
  supplierCostMinor: bigint | null;
  /** US dollars per 1 unit of the supplier's currency x 1e8. 100_000_000 for US dollars. */
  supplierFxScaled: bigint | null;
  shippingMinor: bigint;
  dutiesMinor: bigint;
  taxesMinor: bigint;
  localDeliveryMinor: bigint;
  otherMinor: bigint;
}

export interface Quote {
  supplierCostUsdMinor: bigint;
  landedMinor: bigint;
  sellingMinor: bigint;
  profitMinor: bigint;
  /** Profit as a share of the selling price, in basis points (rounded down). */
  marginBps: number;
  /** Profit as a share of the landed cost, in basis points (rounded down). */
  markupBps: number;
}

const SCALE = 100_000_000n;
const up = (n: bigint, d: bigint): bigint => (n + d - 1n) / d;

/** Cost in the shop's currency plus everything it takes to get the item to the customer. Null without a usable cost. */
export function landedCost(i: LandedInputs): { supplierCostUsdMinor: bigint; landedMinor: bigint } | null {
  if (i.supplierCostMinor === null || i.supplierCostMinor <= 0n || i.supplierFxScaled === null || i.supplierFxScaled <= 0n) return null;
  const extras = [i.shippingMinor, i.dutiesMinor, i.taxesMinor, i.localDeliveryMinor, i.otherMinor];
  if (extras.some((x) => x < 0n)) return null;
  const supplierCostUsdMinor = up(i.supplierCostMinor * i.supplierFxScaled, SCALE);
  return { supplierCostUsdMinor, landedMinor: extras.reduce((sum, x) => sum + x, supplierCostUsdMinor) };
}

/** `value` is basis points for MARGIN and MARKUP, US cents for PROFIT. Null when it cannot give a price. */
export function sellingPrice(landedMinor: bigint, method: PriceMethod, value: bigint): bigint | null {
  if (landedMinor <= 0n || value < 0n) return null;
  if (method === "MARGIN") return value >= 10_000n ? null : up(landedMinor * 10_000n, 10_000n - value);
  if (method === "MARKUP") return landedMinor + up(landedMinor * value, 10_000n);
  return landedMinor + value;
}

export function quotePrice(i: LandedInputs, method: PriceMethod | null, value: bigint | null): Quote | null {
  const landed = landedCost(i);
  if (!landed || method === null || value === null) return null;
  const sellingMinor = sellingPrice(landed.landedMinor, method, value);
  if (sellingMinor === null) return null;
  const profitMinor = sellingMinor - landed.landedMinor;
  return {
    ...landed,
    sellingMinor,
    profitMinor,
    marginBps: Number((profitMinor * 10_000n) / sellingMinor),
    markupBps: Number((profitMinor * 10_000n) / landed.landedMinor),
  };
}

/** What still stands between a tracked product and being fully checked. */
export type ProductCheck = "VERIFIED" | "PRICE_PENDING" | "IMAGE_PENDING" | "NEEDS_REVIEW";
export function productChecks(p: { costVerified: boolean; imageExact: boolean; reviewNote: string }): ProductCheck[] {
  const open: ProductCheck[] = [];
  if (!p.costVerified) open.push("PRICE_PENDING");
  if (!p.imageExact) open.push("IMAGE_PENDING");
  if (p.reviewNote.trim()) open.push("NEEDS_REVIEW");
  return open.length ? open : ["VERIFIED"];
}
export const CHECK_LABELS: Record<ProductCheck, string> = { VERIFIED: "Verified", PRICE_PENDING: "Price pending", IMAGE_PENDING: "Image pending", NEEDS_REVIEW: "Needs review" };

/** Everything the pricing screen shows for one product. Money is decimal text in US dollars unless noted. */
export interface ProductPricingView {
  product: {
    id: string; title: string; slug: string; brand: string | null; model: string | null; category: string; seller: string;
    status: "DRAFT" | "ACTIVE" | "ARCHIVED"; price: string; images: string[]; attribution: string;
  };
  /** Null until anything has been recorded for this product. */
  pricing: {
    competitorPrice: string | null; competitorName: string; competitorUrl: string; competitorPageDate: string | null; competitorCheckedAt: string | null;
    supplierName: string; supplierUrl: string; supplierCurrency: string; supplierCost: string | null;
    shipping: string; duties: string; taxes: string; localDelivery: string; other: string;
    method: "MARGIN" | "MARKUP" | "PROFIT" | null; value: string | null;
    costVerifiedAt: string | null; imageStatus: "EXACT" | "GENERIC" | "PENDING"; imageSource: string; reviewNote: string;
    /** US dollars per unit of the supplier currency, when one is on file. */
    supplierRate: string | null;
  } | null;
  quote: { supplierCostUsd: string; landed: string; selling: string; profit: string; marginBps: number; markupBps: number } | null;
  /** Profit and margin at the price shoppers pay now, when the cost is known. */
  atCurrentPrice: { profit: string; marginBps: number } | null;
  checks: ProductCheck[];
}
