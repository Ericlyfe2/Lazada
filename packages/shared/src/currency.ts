export const CURRENCY_CODES = ["USD", "GHS", "GBP"] as const;
export type CurrencyCode = (typeof CURRENCY_CODES)[number];

/** Every price, order, payment and payout is stored and charged in US dollars (minor unit: cents). */
export const BASE_CURRENCY: CurrencyCode = "USD";
/** What shoppers see. */
export const DEFAULT_DISPLAY_CURRENCY: CurrencyCode = "USD";
/**
 * The only currencies a shopper can be shown. The platform is US-dollar only; GHS and GBP stay in CURRENCY_CODES because
 * old rows and supplier price lists (a Ghanaian wholesaler quotes in cedis, for example) still name them, and the
 * conversion engine turns those into dollars.
 */
export const DISPLAY_CURRENCIES: readonly CurrencyCode[] = ["USD"];

/** Minor-unit exponent per currency. Always read from here, never assume 2. */
export const EXPONENT: Readonly<Record<CurrencyCode, number>> = {
  USD: 2,
  GHS: 2,
  GBP: 2,
};

export const LOCALE: Readonly<Record<CurrencyCode, string>> = {
  USD: "en-US",
  GHS: "en-GH",
  GBP: "en-GB",
};

export const SYMBOL: Readonly<Record<CurrencyCode, string>> = {
  USD: "$",
  GHS: "GH₵",
  GBP: "£",
};

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && (CURRENCY_CODES as readonly string[]).includes(value);
}

/** Last-resort rates (target units per 1 USD, scaled 1e8) when cache and DB are empty. */
export const FLOOR_RATE_SCALED: Readonly<Record<CurrencyCode, bigint>> = {
  USD: 100_000_000n,
  GHS: 1_222_000_000n,
  GBP: 79_000_000n,
};

/** Flat US shipping in cents. Standard is free when every item ships free. */
export const SHIPPING_MINOR = { standard: 599n, express: 1499n } as const;
export const SHIPPING_LABEL = { standard: "Standard (3-5 business days)", express: "Express (1-2 business days)" } as const;
