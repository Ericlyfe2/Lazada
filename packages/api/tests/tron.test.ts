import { describe, expect, it } from "vitest";
import {
  USDT_TRC20_CONTRACT,
  classifyUsdtPayment,
  tronscanTxUrl,
  usdtUnitsForUsdMinor,
  type TronTxInfo,
  type UsdtExpectation,
} from "../src/modules/payments/providers/tron.js";

/**
 * Pure verification logic for USDT (TRC-20) payments: nothing here touches a network. A payment is only
 * "SUCCEEDED" when the right token reaches our exact address with enough value and confirmations.
 */

const OUR = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";
const expect20: UsdtExpectation = { toAddress: OUR, minUnits: 20_000_000n, requiredConfirmations: 19 };

function tx(partial: Partial<TronTxInfo>): TronTxInfo {
  return { confirmed: true, confirmations: 25, contractRet: "SUCCESS", ...partial };
}
function transfer(amount: string, over: Partial<{ to: string; contract: string }> = {}) {
  return { to_address: over.to ?? OUR, contract_address: over.contract ?? USDT_TRC20_CONTRACT, amount_str: amount, symbol: "USDT", decimals: 6 };
}

describe("usdtUnitsForUsdMinor", () => {
  it("converts US cents to USDT base units at 1:1", () => {
    expect(usdtUnitsForUsdMinor(2000n)).toBe(20_000_000n); // $20.00 -> 20 USDT
    expect(usdtUnitsForUsdMinor(1n)).toBe(10_000n); // 1 cent -> 0.01 USDT
    expect(usdtUnitsForUsdMinor(0n)).toBe(0n);
  });
});

describe("classifyUsdtPayment", () => {
  it("accepts a confirmed, sufficient payment to our address", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("20000000")] }), expect20);
    expect(v.status).toBe("SUCCEEDED");
    expect(v.paidUnits).toBe(20_000_000n);
    expect(v.confirmations).toBe(25);
  });

  it("accepts an overpayment (at least the minimum)", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("25000000")] }), expect20);
    expect(v.status).toBe("SUCCEEDED");
    expect(v.paidUnits).toBe(25_000_000n);
  });

  it("sums multiple transfers to our address", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("12000000"), transfer("8000000")] }), expect20);
    expect(v.status).toBe("SUCCEEDED");
    expect(v.paidUnits).toBe(20_000_000n);
  });

  it("stays PENDING below the required confirmations", () => {
    const v = classifyUsdtPayment(tx({ confirmations: 3, trc20TransferInfo: [transfer("20000000")] }), expect20);
    expect(v.status).toBe("PENDING");
    expect(v.confirmations).toBe(3);
    expect(v.paidUnits).toBe(20_000_000n);
  });

  it("stays PENDING when the transaction is not yet confirmed", () => {
    const v = classifyUsdtPayment(tx({ confirmed: false, confirmations: 25, trc20TransferInfo: [transfer("20000000")] }), expect20);
    expect(v.status).toBe("PENDING");
  });

  it("rejects a transfer to a different address", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("20000000", { to: "TAnotherAddressXXXXXXXXXXXXXXXXXXXXX" })] }), expect20);
    expect(v.status).toBe("FAILED");
    expect(v.paidUnits).toBe(0n);
  });

  it("rejects a transfer of a different token (wrong contract)", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("20000000", { contract: "TXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX" })] }), expect20);
    expect(v.status).toBe("FAILED");
  });

  it("rejects an underpayment", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("19999999")] }), expect20);
    expect(v.status).toBe("FAILED");
    expect(v.paidUnits).toBe(19_999_999n);
  });

  it("rejects a reverted transaction even if a transfer is listed", () => {
    const v = classifyUsdtPayment(tx({ contractRet: "REVERT", trc20TransferInfo: [transfer("20000000")] }), expect20);
    expect(v.status).toBe("FAILED");
  });

  it("reads the execution result from the ret array", () => {
    const v = classifyUsdtPayment({ confirmed: true, confirmations: 25, ret: [{ contractRet: "OUT_OF_ENERGY" }], trc20TransferInfo: [transfer("20000000")] }, expect20);
    expect(v.status).toBe("FAILED");
  });

  it("accepts the single-object tokenTransferInfo shape", () => {
    const v = classifyUsdtPayment(tx({ tokenTransferInfo: transfer("20000000") }), expect20);
    expect(v.status).toBe("SUCCEEDED");
  });

  it("treats a non-integer amount as zero (never parses a float)", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [transfer("20.0")] }), expect20);
    expect(v.status).toBe("FAILED");
    expect(v.paidUnits).toBe(0n);
  });

  it("fails on a missing transaction", () => {
    expect(classifyUsdtPayment(null, expect20).status).toBe("FAILED");
    expect(classifyUsdtPayment(undefined, expect20).status).toBe("FAILED");
  });

  it("fails when there are no transfers at all", () => {
    const v = classifyUsdtPayment(tx({ trc20TransferInfo: [] }), expect20);
    expect(v.status).toBe("FAILED");
  });
});

describe("tronscanTxUrl", () => {
  it("builds an explorer link", () => {
    expect(tronscanTxUrl("abc123")).toBe("https://tronscan.org/#/transaction/abc123");
  });
});
