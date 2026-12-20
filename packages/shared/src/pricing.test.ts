import { describe, expect, it } from "vitest";
import { landedCost, quotePrice, sellingPrice, type LandedInputs } from "./pricing.js";

const inputs: LandedInputs = { supplierCostMinor: 100_000n, supplierFxScaled: 100_000_000n, shippingMinor: 10_000n, dutiesMinor: 0n, taxesMinor: 0n, localDeliveryMinor: 0n, otherMinor: 5_000n };

describe("selling price from cost", () => {
  it("$1,000 + $100 + $50 at a 20% margin sells at $1,437.50 and earns $287.50", () => {
    expect(quotePrice(inputs, "MARGIN", 2000n)).toMatchObject({ landedMinor: 115_000n, sellingMinor: 143_750n, profitMinor: 28_750n, marginBps: 2000, markupBps: 2500 });
  });

  it("keeps margin and markup apart: a 20% markup is only a 16.66% margin", () => {
    expect(quotePrice(inputs, "MARKUP", 2000n)).toMatchObject({ sellingMinor: 138_000n, profitMinor: 23_000n, markupBps: 2000, marginBps: 1666 });
  });

  it("adds a fixed profit", () => {
    expect(quotePrice(inputs, "PROFIT", 30_000n)).toMatchObject({ sellingMinor: 145_000n, profitMinor: 30_000n });
  });

  it("includes every extra cost and converts the supplier's currency, rounding up", () => {
    expect(landedCost({ ...inputs, dutiesMinor: 700n, taxesMinor: 300n, localDeliveryMinor: 250n })?.landedMinor).toBe(116_250n);
    // 1,000.00 cedis at 0.0831730 dollars each is $83.18 (83.173 rounded up), plus $150 of extras
    expect(landedCost({ ...inputs, supplierFxScaled: 8_317_300n })).toEqual({ supplierCostUsdMinor: 8_318n, landedMinor: 23_318n });
  });

  it("gives no price without a real cost, rate, method or a possible margin", () => {
    expect(quotePrice({ ...inputs, supplierCostMinor: null }, "MARGIN", 2000n)).toBeNull();
    expect(quotePrice({ ...inputs, supplierFxScaled: null }, "MARGIN", 2000n)).toBeNull();
    expect(quotePrice({ ...inputs, supplierCostMinor: 0n }, "MARGIN", 2000n)).toBeNull();
    expect(quotePrice({ ...inputs, shippingMinor: -1n }, "MARGIN", 2000n)).toBeNull();
    expect(quotePrice(inputs, null, 2000n)).toBeNull();
    expect(sellingPrice(100n, "MARGIN", 10_000n)).toBeNull();
    expect(sellingPrice(100n, "MARKUP", -1n)).toBeNull();
  });
});
