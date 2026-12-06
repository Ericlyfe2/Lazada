import { describe, expect, it } from "vitest";
import { convertCart, convertMinor, toMoney, formatMinor, type RateContext } from "./money.js";
import { isCurrencyCode } from "./currency.js";

const USD: RateContext = { code: "USD", rateScaled: 8_180_000n, fetchedAt: new Date("2026-12-06T05:00:00Z") };
const GBP: RateContext = { code: "GBP", rateScaled: 6_460_000n, fetchedAt: new Date("2026-12-06T05:00:00Z") };
const GHS: RateContext = { code: "GHS", rateScaled: 100_000_000n, fetchedAt: new Date("2026-12-06T05:00:00Z") };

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

describe("one product at 4550 pesewas", () => {
  it("converts and formats in GHS, USD and GBP from the same base integer", () => {
    const ghs = toMoney(4550n, GHS);
    const usd = toMoney(4550n, USD);
    const gbp = toMoney(4550n, GBP);
    expect(ghs.formatted).toBe("GH₵45.50");
    expect(usd.displayMinor).toBe(372);
    expect(usd.formatted).toBe("$3.72");
    expect(usd.rate).toBe("0.0818");
    expect(gbp.displayMinor).toBe(294);
    expect(gbp.formatted).toBe("£2.94");
    for (const m of [ghs, usd, gbp]) {
      expect(m.baseMinor).toBe(4550);
      expect(m.baseCurrency).toBe("GHS");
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
    for (const rate of [8_180_000n, 6_460_000n, 7_777_777n]) {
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
    expect(convertCart([], 8_180_000n)).toEqual({ total: 0n, lines: [] });
  });
});

describe("currency guard", () => {
  it("rejects unsupported codes", () => {
    expect(isCurrencyCode("USD")).toBe(true);
    expect(isCurrencyCode("EUR")).toBe(false);
    expect(isCurrencyCode(undefined)).toBe(false);
  });
});

import { decimalToMinor } from "./money.js";
describe("decimalToMinor", () => {
  it("parses exactly and rejects extra precision", () => {
    expect(decimalToMinor("45.50", "GHS")).toBe(4550n);
    expect(decimalToMinor("45", "USD")).toBe(4500n);
    expect(decimalToMinor("0.5", "GBP")).toBe(50n);
    expect(decimalToMinor("1234567.89", "GHS")).toBe(123456789n);
    expect(() => decimalToMinor("1.234", "GHS")).toThrow();
    expect(() => decimalToMinor("-1", "GHS")).toThrow();
    expect(() => decimalToMinor("abc", "GHS")).toThrow();
  });
});
