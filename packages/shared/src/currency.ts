export const CURRENCY_CODES = ["GHS", "USD", "GBP"] as const;
export type CurrencyCode = (typeof CURRENCY_CODES)[number];

export const BASE_CURRENCY: CurrencyCode = "GHS";
/** What shoppers see until they switch. Prices are still stored and charged in BASE_CURRENCY. */
export const DEFAULT_DISPLAY_CURRENCY: CurrencyCode = "USD";

/** Minor-unit exponent per currency. Always read from here, never assume 2. */
export const EXPONENT: Readonly<Record<CurrencyCode, number>> = {
  GHS: 2,
  USD: 2,
  GBP: 2,
};

export const LOCALE: Readonly<Record<CurrencyCode, string>> = {
  GHS: "en-GH",
  USD: "en-US",
  GBP: "en-GB",
};

export const SYMBOL: Readonly<Record<CurrencyCode, string>> = {
  GHS: "GH₵",
  USD: "$",
  GBP: "£",
};

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && (CURRENCY_CODES as readonly string[]).includes(value);
}

/** Last-resort rates (target units per 1 GHS, scaled 1e8) when cache and DB are empty. */
export const FLOOR_RATE_SCALED: Readonly<Record<CurrencyCode, bigint>> = {
  GHS: 100_000_000n,
  USD: 8_180_000n,
  GBP: 6_460_000n,
};

/** Flat shipping fees in GHS pesewas. Standard is free when every item ships free. */
export const SHIPPING_MINOR = { standard: 1500n, express: 3500n } as const;
export const SHIPPING_LABEL = { standard: 'Standard (3-5 days)', express: 'Express (1-2 days)' } as const;
