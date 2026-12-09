import { FlashNodeError } from "./errors.js";

/**
 * JSON-RPC client for a Flashcoin Core node (a Litecoin 0.13.x derivative, so Bitcoin Core 0.13-style RPC).
 *
 * Only the methods in ALLOWED can be called. That is the restriction: Flashcoin Core 0.13 has no per-user
 * RPC permissions, so the node's own login can do anything, including spend. This client never sends
 * `sendtoaddress`, `dumpprivkey`, `signrawtransaction` or similar, and the node must additionally be bound to
 * localhost or a private network (rpcallowip) and never exposed publicly. Credentials are held in memory only
 * and never appear in an error message, a log line or a health report.
 */
export const ALLOWED = [
  "getblockchaininfo",
  "getblockcount",
  "getblockhash",
  "getblock",
  "getblockheader",
  "getbestblockhash",
  "getchaintips",
  "getnetworkinfo",
  "getpeerinfo",
  "getconnectioncount",
  "getrawtransaction",
  "gettransaction",
  "gettxout",
  "listsinceblock",
  "getnewaddress",
  "validateaddress",
  "getmempoolinfo",
] as const;
export type AllowedMethod = (typeof ALLOWED)[number];

export interface RpcOptions {
  url: string;
  user: string;
  password: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface FlashRpc {
  call<T = unknown>(method: AllowedMethod, params?: unknown[]): Promise<T>;
}

const MAX_BODY = 8 * 1024 * 1024;

/**
 * Flashcoin Core prints amounts with TEN decimals (ValueFromAmount uses "%d.%010d"). JSON.parse would turn
 * 12345678.1234567891 into a double and silently lose digits, so money fields are quoted before parsing and read
 * back as exact decimal strings. A money field that still arrives as a bare number is rejected by moneyToAtomic.
 */
const MONEY_FIELD = /("(?:amount|value|fee|balance|total|fees)"\s*:\s*)(-?\d+\.\d+)(?=\s*[,}\]])/g;
export const quoteMoney = (text: string): string => text.replace(MONEY_FIELD, '$1"$2"');

/** "12.5000000000" -> base units, exactly. Refuses numbers, more than ten decimals, exponents and junk. */
export function moneyToAtomic(v: unknown, what: string): bigint {
  if (typeof v !== "string") throw new FlashNodeError("MALFORMED", `${what} arrived as a bare number, which cannot be read exactly`);
  const m = /^(-?)(\d{1,10})(?:\.(\d{1,10}))?$/.exec(v);
  if (!m) throw new FlashNodeError("MALFORMED", `${what} is not a valid amount`);
  const units = BigInt(m[2] ?? "0") * 10_000_000_000n + BigInt((m[3] ?? "").padEnd(10, "0") || "0");
  return m[1] === "-" ? -units : units;
}

export function createRpc(opts: RpcOptions): FlashRpc {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const doFetch = opts.fetchImpl ?? fetch;
  const auth = `Basic ${Buffer.from(`${opts.user}:${opts.password}`).toString("base64")}`;
  let id = 0;

  return {
    async call<T>(method: AllowedMethod, params: unknown[] = []): Promise<T> {
      if (!(ALLOWED as readonly string[]).includes(method)) throw new FlashNodeError("UNSUPPORTED", `RPC method ${method} is not allowed by this client`);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      let res: Response;
      try {
        res = await doFetch(opts.url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: auth },
          body: JSON.stringify({ jsonrpc: "1.0", id: (id += 1), method, params }),
          signal: ctl.signal,
          redirect: "error",
        });
      } catch (e) {
        if (ctl.signal.aborted) throw new FlashNodeError("TIMEOUT", `Flashcoin node did not answer ${method} within ${timeoutMs} ms`);
        const code = (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code ?? "network error";
        throw new FlashNodeError("UNREACHABLE", `Flashcoin node is unreachable (${code})`);
      } finally {
        clearTimeout(timer);
      }

      if (res.status === 401 || res.status === 403) throw new FlashNodeError("AUTH", "Flashcoin node refused the RPC credentials");

      let text: string;
      try {
        text = await res.text();
      } catch {
        throw new FlashNodeError("MALFORMED", "Flashcoin node reply could not be read");
      }
      if (text.length > MAX_BODY) throw new FlashNodeError("MALFORMED", "Flashcoin node reply is too large");

      let body: unknown;
      try {
        body = JSON.parse(quoteMoney(text));
      } catch {
        // Bitcoin-style nodes answer 404/500 with a JSON-RPC error body; anything else is not our node.
        throw new FlashNodeError("MALFORMED", `Flashcoin node returned a non-JSON reply (HTTP ${res.status})`);
      }
      if (typeof body !== "object" || body === null || !("result" in body)) {
        throw new FlashNodeError("MALFORMED", "Flashcoin node reply is not a JSON-RPC response");
      }
      const { result, error } = body as { result: unknown; error?: { code?: number; message?: string } | null };
      if (error) {
        const code = typeof error.code === "number" ? error.code : undefined;
        if (code === -32601) throw new FlashNodeError("UNSUPPORTED", `Flashcoin node does not support ${method}`, code);
        if (code === -28) throw new FlashNodeError("WARMING_UP", "Flashcoin node is still starting up", code);
        throw new FlashNodeError("RPC_ERROR", `Flashcoin node rejected ${method}: ${String(error.message ?? "unknown error").slice(0, 200)}`, code);
      }
      return result as T;
    },
  };
}

/** Narrowing helpers: a malformed field is a node failure, never a guess. */
export function asObject(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new FlashNodeError("MALFORMED", `${what} is not an object`);
  return v as Record<string, unknown>;
}
export function asNumber(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new FlashNodeError("MALFORMED", `${what} is not a number`);
  return v;
}
export function asString(v: unknown, what: string): string {
  if (typeof v !== "string") throw new FlashNodeError("MALFORMED", `${what} is not a string`);
  return v;
}
