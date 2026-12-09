import { describe, expect, it } from "vitest";
import { FLASH_FACTS, flashAtomicToGhsMinor, formatFlash, ghsToFlashAtomic, parseFlash } from "./flashcoin.js";

/**
 * Pure arithmetic only. These tests prove the maths is exact; they say nothing about whether Flashcoin payments
 * work, because no Flashcoin node, address or price source has been verified.
 */
describe("FLASH amounts", () => {
  it("uses ten decimal places, as the original source defines", () => {
    expect(FLASH_FACTS.unitsPerFlash).toBe(10_000_000_000n);
    expect(parseFlash("1")).toBe(10_000_000_000n);
    expect(parseFlash("0.0000000001")).toBe(1n);
    expect(parseFlash("12.5")).toBe(125_000_000_000n);
    expect(formatFlash(1n)).toBe("0.0000000001");
    expect(formatFlash(125_000_000_000n)).toBe("12.5000000000");
  });

  it("refuses anything that is not a plain amount", () => {
    for (const bad of ["", "-1", "+1", "1e3", "1.00000000001", "1,5", "abc", "0x10", " ", "1.", ".5", "1 000"]) {
      expect(parseFlash(bad), bad).toBeNull();
    }
    expect(parseFlash("900000000")).toBe(9_000_000_000_000_000_000n);
    expect(parseFlash("900000000.0000000001")).toBeNull(); // above MAX_MONEY
    expect(parseFlash("1000000000")).toBeNull();
  });

  it("round-trips every amount exactly", () => {
    for (const text of ["0.0000000000", "0.0000000001", "1.0000000000", "123456789.1234567891", "899999999.9999999999"]) {
      const n = parseFlash(text);
      expect(n, text).not.toBeNull();
      expect(formatFlash(n ?? 0n)).toBe(text);
    }
  });
});

describe("pricing an order in FLASH", () => {
  const half = 50_000_000n; // 1 FLASH = 0.50 GHS

  it("converts exactly when the maths divides evenly", () => {
    // GH₵100.00 at 0.50 GHS per FLASH is 200 FLASH
    expect(formatFlash(ghsToFlashAtomic(10_000n, half) ?? 0n)).toBe("200.0000000000");
    // GH₵0.01 is 0.02 FLASH
    expect(formatFlash(ghsToFlashAtomic(1n, half) ?? 0n)).toBe("0.0200000000");
  });

  it("rounds up, so the customer never pays less than the order is worth", () => {
    // 1 pesewa at 3 GHS per FLASH = 0.00333... FLASH; the next base unit up is 0.0033333334
    const three = 300_000_000n;
    expect(formatFlash(ghsToFlashAtomic(1n, three) ?? 0n)).toBe("0.0033333334");
    for (const minor of [1n, 7n, 99n, 12_345n, 987_654_321n]) {
      for (const rate of [33_333_333n, 123_456_789n, 700_000_000n, 9_999_999_999n]) {
        const atomic = ghsToFlashAtomic(minor, rate);
        expect(atomic, `${minor} @ ${rate}`).not.toBeNull();
        // what was asked for is worth at least the order, and one base unit less would not be
        expect(flashAtomicToGhsMinor(atomic ?? 0n, rate) ?? 0n).toBeGreaterThanOrEqual(minor);
        expect(flashAtomicToGhsMinor((atomic ?? 1n) - 1n, rate) ?? 0n).toBeLessThan(minor);
      }
    }
  });

  it("refuses a missing, zero or negative rate or amount instead of guessing", () => {
    expect(ghsToFlashAtomic(10_000n, 0n)).toBeNull();
    expect(ghsToFlashAtomic(10_000n, -1n)).toBeNull();
    expect(ghsToFlashAtomic(0n, half)).toBeNull();
    expect(ghsToFlashAtomic(-5n, half)).toBeNull();
    expect(flashAtomicToGhsMinor(1n, 0n)).toBeNull();
  });

  it("stays exact up to the largest amount the network allows, and refuses beyond it", () => {
    const oneGhsPerFlash = 100_000_000n;
    // 900,000,000 FLASH is MAX_MONEY. At 1 GHS per FLASH that is GH₵900,000,000.00 = 90,000,000,000 pesewas.
    expect(ghsToFlashAtomic(90_000_000_000n, oneGhsPerFlash)).toBe(9_000_000_000_000_000_000n);
    expect(ghsToFlashAtomic(90_000_000_001n, oneGhsPerFlash)).toBeNull();
    // a value above Number.MAX_SAFE_INTEGER pesewas does not lose a digit on the way in
    expect(flashAtomicToGhsMinor(9_007_199_254_740_993n * 10_000_000_000n, oneGhsPerFlash)).toBe(9_007_199_254_740_993n * 100n);
  });
});

describe("recorded source facts", () => {
  it("keeps the network constants as read from the source", () => {
    expect(FLASH_FACTS.mainnet.p2pPort).toBe(7107);
    expect(FLASH_FACTS.testnet.p2pPort).toBe(17107);
    expect(FLASH_FACTS.mainnet.genesisHash).toMatch(/^[0-9a-f]{64}$/);
    expect(FLASH_FACTS.mainnet.messageStart).toBe("fbc0b6db");
  });
});
