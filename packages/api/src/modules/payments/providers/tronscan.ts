/**
 * Tronscan HTTP client — the one place that talks to the public Tron explorer.
 *
 * It fetches a transaction by hash, parses only the fields we trust into a {@link TronTxInfo}, and hands that to
 * the pure verifier in ./tron.ts. It never sends a buyer secret anywhere: the hash is a public reference the buyer
 * copies from their own wallet after they have already sent the funds. The receiving address and required
 * confirmations come from server config, never from the client.
 *
 * Transport is the injected {@link HttpFn}, so tests exercise this exact code path against a fake instead of the
 * real network.
 */

import {
  classifyUsdtPayment,
  type Trc20Transfer,
  type TronTxInfo,
  type UsdtExpectation,
  type UsdtVerdict,
} from "./tron.js";
import { httpFetch, providerError, ProviderError, type HttpFn } from "./types.js";

/** Public Tronscan API host. A key is optional; unauthenticated reads work but are rate-limited. */
export const TRONSCAN_DEFAULT_BASE_URL = "https://apilist.tronscanapi.com";

/** The header Tronscan/TronGrid use for an API key. */
const API_KEY_HEADER = "TRON-PRO-API-KEY";

/** A Tron transaction hash is 32 bytes, i.e. 64 hex characters. */
const TX_HASH = /^[0-9a-f]{64}$/;

/** True when `hash` is a syntactically valid Tron transaction hash. Case-insensitive; the API wants lower case. */
export function isTronTxHash(hash: string): boolean {
  return TX_HASH.test(hash.trim().toLowerCase());
}

export interface TronscanDeps {
  /** Transport. Defaults to the real `fetch`-based client; tests pass a fake. */
  http?: HttpFn;
  /** API base URL. Defaults to the public host; tests point it at a fake. */
  baseUrl?: string;
  /** Optional API key, sent as the TRON-PRO-API-KEY header when present. Never logged. */
  apiKey?: string | null;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Pull only the transfer fields the verifier reads, coercing types. Returns null for anything that is not an object. */
function parseTransfer(raw: unknown): Trc20Transfer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const t: Trc20Transfer = {};
  const to = str(r["to_address"]);
  if (to !== undefined) t.to_address = to;
  const from = str(r["from_address"]);
  if (from !== undefined) t.from_address = from;
  const contract = str(r["contract_address"]);
  if (contract !== undefined) t.contract_address = contract;
  const amount = str(r["amount_str"]);
  if (amount !== undefined) t.amount_str = amount;
  const decimals = num(r["decimals"]);
  if (decimals !== undefined) t.decimals = decimals;
  const symbol = str(r["symbol"]);
  if (symbol !== undefined) t.symbol = symbol;
  return t;
}

/**
 * Narrow a raw Tronscan `transaction-info` body to the fields we trust. Returns null when the explorer has no record
 * of the hash yet: an unknown or not-yet-mined transaction comes back as an empty object `{}` (HTTP 200, no `hash`).
 */
export function parseTronscanTxInfo(raw: unknown): TronTxInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const hash = str(r["hash"]);
  if (hash === undefined) return null; // {} => not found / not mined yet

  const info: TronTxInfo = { hash };
  if (typeof r["confirmed"] === "boolean") info.confirmed = r["confirmed"] as boolean;
  const confirmations = num(r["confirmations"]);
  if (confirmations !== undefined) info.confirmations = confirmations;
  const timestamp = num(r["timestamp"]);
  if (timestamp !== undefined) info.timestamp = timestamp;
  const contractRet = str(r["contractRet"]);
  if (contractRet !== undefined) info.contractRet = contractRet;
  if (typeof r["revert"] === "boolean") info.revert = r["revert"] as boolean;

  const arr = r["trc20TransferInfo"];
  if (Array.isArray(arr)) {
    info.trc20TransferInfo = arr.map(parseTransfer).filter((t): t is Trc20Transfer => t !== null);
  } else {
    const single = parseTransfer(r["tokenTransferInfo"]);
    if (single) info.tokenTransferInfo = single;
  }
  return info;
}

/**
 * Fetch and parse a transaction from Tronscan. Returns the parsed info, or null when the hash is unknown (so the
 * caller can keep waiting rather than treat "not seen yet" as a failure). Throws {@link ProviderError} only when the
 * explorer itself errors (bad status, non-JSON, unreachable) so a transient outage is retried, not read as "no pay".
 */
export async function fetchTronscanTx(hash: string, deps: TronscanDeps = {}): Promise<TronTxInfo | null> {
  if (!isTronTxHash(hash)) {
    throw new ProviderError("TRON_BAD_HASH", "That is not a valid Tron transaction hash.", false);
  }
  const http = deps.http ?? httpFetch;
  const baseUrl = (deps.baseUrl ?? TRONSCAN_DEFAULT_BASE_URL).replace(/\/$/, "");
  const headers: Record<string, string> = { accept: "application/json" };
  if (deps.apiKey) headers[API_KEY_HEADER] = deps.apiKey;

  const url = `${baseUrl}/api/transaction-info?hash=${encodeURIComponent(hash.trim().toLowerCase())}`;
  const res = await http(url, { method: "GET", headers });
  if (res.status < 200 || res.status >= 300) throw providerError(res, "TRONSCAN_ERROR");

  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    throw new ProviderError("TRONSCAN_BAD_JSON", "Tronscan returned a response that was not JSON.", true, res.status);
  }
  return parseTronscanTxInfo(body);
}

/**
 * Verify a USDT (TRC-20) payment by its on-chain transaction hash. Fetches the transaction from Tronscan and runs the
 * pure {@link classifyUsdtPayment} against what we expected. A not-found transaction is PENDING, not FAILED: the buyer
 * may have only just broadcast it.
 */
export async function verifyUsdtPayment(hash: string, expect: UsdtExpectation, deps: TronscanDeps = {}): Promise<UsdtVerdict> {
  const info = await fetchTronscanTx(hash, deps);
  if (info === null) {
    return {
      status: "PENDING",
      confirmations: 0,
      paidUnits: 0n,
      reason: "No transaction with that hash on-chain yet. If you have just paid, wait a minute and check again.",
    };
  }
  return classifyUsdtPayment(info, expect);
}
