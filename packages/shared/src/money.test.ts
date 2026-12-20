import { describe, expect, it } from "vitest";
import { convertCart, convertMinor, toMoney, formatMinor, type RateContext } from "./money.js";
import { BASE_CURRENCY, DISPLAY_CURRENCIES, isCurrencyCode } from "./currency.js";

// The base currency is US dollars: its rate is 1, and other currencies are "units per 1 USD".
const USD: RateContext = { code: "USD", rateScaled: 100_000_000n, fetchedAt: new Date("2026-12-06T05:00:00Z") };
const GBP: RateContext = { code: "GBP", rateScaled: 79_000_000n, fetchedAt: new Date("2026-12-06T05:00:00Z") };
const GHS: RateContext = { code: "GHS", rateScaled: 1_222_000_000n, fetchedAt: new Date("2026-12-06T05:00:00Z") };

describe("convertMinor", () => {
  it("rounds half away from zero, positive", () => {
    expect(convertMinor(5n, 50_000_000n)).toBe(3n); // 2.5 -> 3
    expect(convertMinor(1n, 49_999_999n)).toBe(0n); // 0.49999999 -> 0
    expect(convertMinor(3n, 50_000_000n)).toBe(2n); // 1.5 -> 2
  });
  it("rounds half away from zero, negative", () => {
    expect(convertMinor(-5n, 50_000_000n)).toBe(-3n);
    expect(convertMinor(-3n, 50_000_000n)).toBe(-2n);
    expect(convertMinor(-1n, 49_999_999n)).toBe(0n);
  });
  it("is exact for large values (no float drift)", () => {
    expect(convertMinor(9_007_199_254_740_993n, 100_000_000n)).toBe(9_007_199_254_740_993n);
  });
});

describe("one product at 4550 cents", () => {
  it("is stored in dollars and still converts exactly for the currencies a supplier may quote in", () => {
    const usd = toMoney(4550n, USD);
    const gbp = toMoney(4550n, GBP);
    const ghs = toMoney(4550n, GHS);
    expect(usd.displayMinor).toBe(4550);
    expect(usd.formatted).toBe("$45.50");
    expect(usd.rate).toBe("1.0");
    expect(gbp.displayMinor).toBe(3595);
    expect(gbp.formatted).toBe("£35.95");
    expect(ghs.displayMinor).toBe(55601);
    expect(ghs.formatted).toBe("GH₵556.01");
    for (const m of [usd, gbp, ghs]) {
      expect(m.baseMinor).toBe(4550);
      expect(m.baseCurrency).toBe("USD");
    }
    expect(usd.rateAsOf).toBe("2026-12-06T05:00:00.000Z");
  });
  it("formats thousands and negatives exactly", () => {
    expect(formatMinor(123_456_789n, "USD")).toBe("$1,234,567.89");
    expect(formatMinor(-5n, "GBP")).toBe("-£0.05");
  });
});

describe("cart conversion", () => {
  const lines = [4550n, 1999n, 3333n];
  it("converts the total, and displayed lines sum to it", () => {
    for (const rate of [79_000_000n, 1_222_000_000n, 7_777_777n]) {
      const baseTotal = lines.reduce((a, b) => a + b, 0n);
      const { total, lines: out } = convertCart(lines, rate);
      expect(total).toBe(convertMinor(baseTotal, rate));
      expect(out.reduce((a, b) => a + b, 0n)).toBe(total);
    }
  });
  it("hits the sum-mismatch case and fixes it", () => {
    // 3 x 0.5 -> each rounds to 1 (sum 3) but total 1.5 -> 2
    const { total, lines: out } = convertCart([1n, 1n, 1n], 50_000_000n);
    expect(total).toBe(2n);
    expect(out.reduce((a, b) => a + b, 0n)).toBe(2n);
  });
  it("handles empty carts", () => {
    expect(convertCart([], 79_000_000n)).toEqual({ total: 0n, lines: [] });
  });
});

describe("currency guard", () => {
  it("rejects unsupported codes", () => {
    expect(isCurrencyCode("USD")).toBe(true);
    expect(DISPLAY_CURRENCIES).toEqual(["USD", "GHS"]);
    expect(BASE_CURRENCY).toBe("USD");
    expect(isCurrencyCode("EUR")).toBe(false);
    expect(isCurrencyCode(undefined)).toBe(false);
  });
});

import { decimalToMinor } from "./money.js";
describe("decimalToMinor", () => {
  it("parses exactly and rejects extra precision", () => {
    expect(decimalToMinor("45.50", "USD")).toBe(4550n);
    expect(decimalToMinor("45", "USD")).toBe(4500n);
    expect(decimalToMinor("0.5", "GBP")).toBe(50n);
    expect(decimalToMinor("1234567.89", "USD")).toBe(123456789n);
    expect(() => decimalToMinor("1.234", "USD")).toThrow();
    expect(() => decimalToMinor("-1", "USD")).toThrow();
    expect(() => decimalToMinor("abc", "USD")).toThrow();
  });
});
