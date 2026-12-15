import { describe, expect, it } from "vitest";
import { USDT_TRC20_CONTRACT, type UsdtExpectation } from "../src/modules/payments/providers/tron.js";
import {
  fetchTronscanTx,
  isTronTxHash,
  parseTronscanTxInfo,
  verifyUsdtPayment,
  TRONSCAN_DEFAULT_BASE_URL,
} from "../src/modules/payments/providers/tronscan.js";
import { ProviderError, type HttpFn, type HttpResponse } from "../src/modules/payments/providers/types.js";

/**
 * The Tronscan HTTP client against an injected fake transport: it fetches a transaction by hash, parses only the
 * fields we trust, and feeds them to the pure verifier. Nothing here touches the real network.
 */

const OUR = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";
const HASH = "4926b6d884b6502d29e5b9b59fbed7220f9058bbcf9b123e5b034abd501aeb22";
const expect20: UsdtExpectation = { toAddress: OUR, minUnits: 20_000_000n, requiredConfirmations: 19 };

const ok = (body: unknown): HttpResponse => ({ status: 200, body: JSON.stringify(body), headers: {} });

/** A fake transport that records the calls it received and replies with a fixed response. */
function fake(response: HttpResponse | ((url: string) => HttpResponse)): { http: HttpFn; calls: { url: string; headers: Record<string, string> }[] } {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const http: HttpFn = (url, init) => {
    calls.push({ url, headers: init.headers });
    return Promise.resolve(typeof response === "function" ? response(url) : response);
  };
  return { http, calls };
}

/** A confirmed USDT transfer to our address, in the real Tronscan transaction-info shape (extra fields included). */
function confirmedBody(amount: string, over: Partial<{ to: string; contract: string; confirmed: boolean; confirmations: number; contractRet: string; revert: boolean }> = {}) {
  return {
    hash: HASH,
    block: 88884806,
    confirmed: over.confirmed ?? true,
    confirmations: over.confirmations ?? 25,
    contractRet: over.contractRet ?? "SUCCESS",
    revert: over.revert ?? false,
    toAddress: USDT_TRC20_CONTRACT,
    trc20TransferInfo: [
      {
        symbol: "USDT",
        to_address: over.to ?? OUR,
        contract_address: over.contract ?? USDT_TRC20_CONTRACT,
        type: "Transfer",
        decimals: 6,
        name: "Tether USD",
        from_address: "TJXsRMkeK3UhpBmdLQbqMRHVEdUhKGzXmb",
        amount_str: amount,
        status: 0,
      },
    ],
  };
}

describe("isTronTxHash", () => {
  it("accepts 64 hex characters, rejects everything else", () => {
    expect(isTronTxHash(HASH)).toBe(true);
    expect(isTronTxHash(HASH.toUpperCase())).toBe(true);
    expect(isTronTxHash("  " + HASH + "  ")).toBe(true);
    expect(isTronTxHash("abc")).toBe(false);
    expect(isTronTxHash(HASH + "ab")).toBe(false);
    expect(isTronTxHash("g".repeat(64))).toBe(false);
  });
});

describe("parseTronscanTxInfo", () => {
  it("returns null for the empty object Tronscan sends for an unknown hash", () => {
    expect(parseTronscanTxInfo({})).toBeNull();
    expect(parseTronscanTxInfo(null)).toBeNull();
    expect(parseTronscanTxInfo("nope")).toBeNull();
  });

  it("keeps only the trusted fields and coerces types", () => {
    const info = parseTronscanTxInfo(confirmedBody("20000000"));
    expect(info).not.toBeNull();
    expect(info!.hash).toBe(HASH);
    expect(info!.confirmed).toBe(true);
    expect(info!.confirmations).toBe(25);
    expect(info!.contractRet).toBe("SUCCESS");
    expect(info!.revert).toBe(false);
    expect(info!.trc20TransferInfo).toHaveLength(1);
    expect(info!.trc20TransferInfo![0]).toEqual({
      symbol: "USDT",
      to_address: OUR,
      contract_address: USDT_TRC20_CONTRACT,
      decimals: 6,
      from_address: "TJXsRMkeK3UhpBmdLQbqMRHVEdUhKGzXmb",
      amount_str: "20000000",
    });
  });

  it("reads the single-object tokenTransferInfo shape when no array is present", () => {
    const info = parseTronscanTxInfo({ hash: HASH, confirmed: true, confirmations: 25, contractRet: "SUCCESS", tokenTransferInfo: { to_address: OUR, contract_address: USDT_TRC20_CONTRACT, amount_str: "20000000" } });
    expect(info!.tokenTransferInfo?.amount_str).toBe("20000000");
    expect(info!.trc20TransferInfo).toBeUndefined();
  });
});

describe("fetchTronscanTx", () => {
  it("rejects a malformed hash before making any request", async () => {
    const { http, calls } = fake(ok({}));
    await expect(fetchTronscanTx("not-a-hash", { http })).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(0);
  });

  it("calls the transaction-info endpoint with the lower-cased hash", async () => {
    const { http, calls } = fake(ok(confirmedBody("20000000")));
    await fetchTronscanTx(HASH.toUpperCase(), { http, baseUrl: "https://fake.test" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://fake.test/api/transaction-info?hash=${HASH}`);
  });

  it("sends the API key header only when a key is configured", async () => {
    const withKey = fake(ok(confirmedBody("20000000")));
    await fetchTronscanTx(HASH, { http: withKey.http, apiKey: "secret-key" });
    expect(withKey.calls[0]!.headers["TRON-PRO-API-KEY"]).toBe("secret-key");
    expect(withKey.calls[0]!.url.startsWith(TRONSCAN_DEFAULT_BASE_URL)).toBe(true);

    const noKey = fake(ok(confirmedBody("20000000")));
    await fetchTronscanTx(HASH, { http: noKey.http });
    expect(noKey.calls[0]!.headers["TRON-PRO-API-KEY"]).toBeUndefined();
  });

  it("returns null for an unknown hash (empty object)", async () => {
    const { http } = fake(ok({}));
    expect(await fetchTronscanTx(HASH, { http })).toBeNull();
  });

  it("throws a retryable ProviderError on a 5xx", async () => {
    const { http } = fake({ status: 503, body: "upstream down", headers: {} });
    await expect(fetchTronscanTx(HASH, { http })).rejects.toMatchObject({ retryable: true });
  });

  it("throws when the body is not JSON", async () => {
    const { http } = fake({ status: 200, body: "<html>rate limited</html>", headers: {} });
    await expect(fetchTronscanTx(HASH, { http })).rejects.toMatchObject({ code: "TRONSCAN_BAD_JSON" });
  });
});

describe("verifyUsdtPayment", () => {
  it("SUCCEEDED for a confirmed, sufficient payment to our address", async () => {
    const { http } = fake(ok(confirmedBody("20000000")));
    const v = await verifyUsdtPayment(HASH, expect20, { http });
    expect(v.status).toBe("SUCCEEDED");
    expect(v.paidUnits).toBe(20_000_000n);
    expect(v.confirmations).toBe(25);
  });

  it("PENDING when the hash is not on-chain yet", async () => {
    const { http } = fake(ok({}));
    const v = await verifyUsdtPayment(HASH, expect20, { http });
    expect(v.status).toBe("PENDING");
    expect(v.paidUnits).toBe(0n);
  });

  it("PENDING below the required confirmations", async () => {
    const { http } = fake(ok(confirmedBody("20000000", { confirmed: false, confirmations: 4 })));
    const v = await verifyUsdtPayment(HASH, expect20, { http });
    expect(v.status).toBe("PENDING");
    expect(v.confirmations).toBe(4);
  });

  it("FAILED for a reverted transaction", async () => {
    const { http } = fake(ok(confirmedBody("20000000", { revert: true })));
    const v = await verifyUsdtPayment(HASH, expect20, { http });
    expect(v.status).toBe("FAILED");
  });

  it("FAILED for a payment to a different address", async () => {
    const { http } = fake(ok(confirmedBody("20000000", { to: "TAnotherAddressXXXXXXXXXXXXXXXXXXXXX" })));
    const v = await verifyUsdtPayment(HASH, expect20, { http });
    expect(v.status).toBe("FAILED");
    expect(v.paidUnits).toBe(0n);
  });

  it("FAILED for an underpayment", async () => {
    const { http } = fake(ok(confirmedBody("19999999")));
    const v = await verifyUsdtPayment(HASH, expect20, { http });
    expect(v.status).toBe("FAILED");
  });
});
