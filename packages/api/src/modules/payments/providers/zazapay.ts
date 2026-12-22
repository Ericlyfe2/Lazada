/**
 * ZazaPay: the customer sends USDT or USDC to an address made for this one payment. Orders are
 * priced in US dollars, one for one; deposits to the member wallet are priced in cedis, at ZazaPay's rate.
 *
 * What matters here:
 *   - `amount_currency` must be sent. Without it ZazaPay reads the amount as Ghana cedis.
 *   - The address never expires and cannot be closed, so money may arrive after we gave up on a payment. That goes to a person.
 *   - Part of the price may arrive first; the rest goes to the same address.
 *   - A payment that failed to start is safe to forget: its address was never shown to anyone.
 *
 * API: ZazaPay's integration guide (onzazapay.com/api/v1).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { ZAZAPAY_COINS, type ZazapayBalance, type ZazapayCoin, type ZazapayPayout } from "@lazaada/shared";
import type { ZazapayConfig } from "../config.js";
import { ProviderError, type HttpFn, type HttpResponse, type ProviderClient, type ProviderResult, type RequestToPay } from "./types.js";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** Coins have 6 decimals; dollars have 2. */
const PER_CENT = 10_000n;
/** ZazaPay calls a payment complete when it is short by no more than 0.005. */
export const ZAZAPAY_FORGIVEN_UNITS = 5_000n;

/** An amount ZazaPay sent, as text or a number, in millionths. Null when it is not a plain amount. */
export function coinUnits(v: unknown): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(typeof v === "number" ? String(v) : typeof v === "string" ? v : "");
  return m ? BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6)) : null;
}

/** Millionths as text, with at least 2 decimals and no needless zeros. */
export function coinText(units: bigint): string {
  const cents = (units % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "");
  return `${units / 1_000_000n}.${cents}`;
}

/** An amount for a person to read. Bitcoin has 8 decimals, so it is kept as ZazaPay wrote it, less needless zeros. */
function amountText(v: unknown): string {
  const m = /^(\d{1,12})(?:\.(\d{1,18}))?$/.exec(typeof v === "number" ? String(v) : typeof v === "string" ? v : "");
  return m ? `${m[1]}.${(m[2] ?? "").replace(/0+$/, "").padEnd(2, "0")}` : "?";
}

const badAnswer = (status: number): ProviderError => new ProviderError("ZAZAPAY_BAD_RESPONSE", "ZazaPay sent an answer we could not read", true, status);

/**
 * A firewall in front of ZazaPay (Cloudflare) turned our server away, so ZazaPay never saw the key. Only ZazaPay can lift it, and the
 * ray ID is how they find the request.
 */
export class ZazapayBlockedError extends ProviderError {
  constructor(public readonly ray: string | null) {
    super("ZAZAPAY_BLOCKED", "Crypto payments are temporarily unavailable. Choose another way to pay.", false, 403);
  }
}

function dataOf(res: HttpResponse): unknown {
  let body: Json = {};
  let readable = true;
  try {
    body = obj(JSON.parse(res.body));
  } catch {
    readable = false; // handled below: no body means no success
  }
  if (res.status >= 200 && res.status < 300) {
    if (body["success"] !== true) throw badAnswer(res.status);
    return body["data"];
  }
  // The reason is for an operator (a wrong key, a missing scope, a blocked address); a customer sees a plain sentence.
  // ZazaPay itself always answers in JSON, so a 403 in any other form came from the firewall in front of it.
  const blocked = res.status === 403 && !readable;
  const ray = str(res.headers["cf-ray"])?.slice(0, 60) ?? null;
  console.warn(JSON.stringify({ event: "payments.zazapay_refused", status: res.status, message: str(body["message"])?.slice(0, 200) ?? null, blocked, ray, mitigated: str(res.headers["cf-mitigated"])?.slice(0, 40) ?? null }));
  if (blocked) throw new ZazapayBlockedError(ray);
  if (res.status === 401 || res.status === 403) throw new ProviderError("ZAZAPAY_AUTH", "Crypto payments are temporarily unavailable. Choose another way to pay.", false, res.status);
  if (res.status === 429) throw new ProviderError("ZAZAPAY_BUSY", "ZazaPay is busy right now. Wait a minute and try again.", false, res.status);
  if (res.status === 400 && /^minimum payment/i.test(str(body["message"]) ?? "")) throw new ProviderError("ZAZAPAY_MINIMUM", "This is below the smallest crypto payment. Choose another way to pay.", false, res.status);
  throw new ProviderError("ZAZAPAY_ERROR", "The crypto payment could not be started or checked right now. Try again, or choose another network.", res.status >= 500, res.status);
}

const isLost = (e: unknown): boolean => e instanceof ProviderError && (e.status === null || e.status >= 500);

/** A payment as ZazaPay has it now. `id` is null when ZazaPay does not know it, so nobody can have paid it. */
export interface ZazapayLookup {
  id: string | null;
  status: string | null;
  confirmed: boolean;
  /** ZazaPay ended it without the full amount: nobody should send to it any more. */
  ended: "failed" | "expired" | null;
  receivedUnits: bigint;
  /** The price in `currency`, in millionths. */
  priceUnits: bigint;
  currency: string | null;
  asset: string | null;
  chain: string | null;
  creditedAt: Date | null;
}

export type ZazapayClient = ProviderClient & {
  /** An address for a payment priced in cedis. The coins to send are ZazaPay's own conversion. */
  createCediPayment(input: { reference: string; coin: ZazapayCoin; amountMinor: bigint }): Promise<{ id: string; address: string; payUnits: bigint }>;
  lookup(reference: string): Promise<ZazapayLookup>;
  /** What the ZazaPay account holds, and its newest payouts to our own wallet. Reads only. */
  balances(): Promise<ZazapayBalance[]>;
  payouts(): Promise<ZazapayPayout[]>;
};

function readLookup(asked: string, data: Json) {
  const id = str(data["id"]);
  const receivedUnits = coinUnits(data["received_amount"] ?? "0");
  const priceUnits = coinUnits(data["price_amount"]);
  const currency = str(data["price_currency"]);
  if (!id || (id !== asked && data["reference"] !== asked) || receivedUnits === null || priceUnits === null || !currency) throw badAnswer(200);
  const status = str(data["status"]);
  const credited = Date.parse(str(data["credited_at"]) ?? "");
  return { id, status, confirmed: status === "confirmed", ended: status === "failed" || status === "expired" ? (status as "failed" | "expired") : null, receivedUnits, priceUnits, currency, asset: str(data["asset"]), chain: str(data["chain"]), creditedAt: Number.isNaN(credited) ? null : new Date(credited) };
}

/** Turns a looked-up payment into our result. Only "confirmed", with the price paid in dollars, counts as paid. */
function readPayment(asked: string, data: Json): ProviderResult {
  const { id, receivedUnits: received, priceUnits: price, currency, status, ended } = readLookup(asked, data);
  const base = {
    providerReference: id,
    failure: null,
    received: coinText(received),
    detail: { transactionId: id, zazapayStatus: status, received: coinText(received), asset: str(data["asset"]), chain: str(data["chain"]) },
  };
  if (status === "confirmed") {
    // More than the price is fine (it stays in the ZazaPay balance). Less than it, by more than ZazaPay forgives, is not.
    const paid = received + ZAZAPAY_FORGIVEN_UNITS >= price ? price : received;
    return { ...base, status: "SUCCEEDED", instructions: null, collected: { amountMinor: paid / PER_CENT, currency } };
  }
  const some = received > 0n;
  if (ended) return { ...base, status: "FAILED", instructions: null, holdsMoney: some, failure: { code: `ZAZAPAY_${ended.toUpperCase()}`, message: "ZazaPay closed this payment, so its address no longer works. Start a new one." } };
  return { ...base, status: "PENDING", instructions: some ? "Part of your payment has arrived. Send the rest to the same address." : WAITING, inFlight: some, holdsMoney: some };
}

const WAITING = "Send the exact amount to the address shown. Your order updates by itself when it arrives.";
const LIST_SIZE = 100;
const LIST_PAGES = 20;

export function createZazapayClient(cfg: ZazapayConfig, http: HttpFn): ZazapayClient {
  const headers = { authorization: `Bearer ${cfg.apiKey}`, accept: "application/json" };
  const get = async (path: string): Promise<HttpResponse> => http(`${cfg.baseUrl}${path}`, { method: "GET", headers });

  async function createPayment(reference: string, coinId: ZazapayCoin, amountMinor: bigint, currency: "USD" | "GHS"): Promise<{ id: string; address: string; payUnits: bigint }> {
    const coin = ZAZAPAY_COINS[coinId];
    const create = async (): Promise<unknown> =>
      dataOf(await http(`${cfg.baseUrl}/tenant/payments/stablecoin`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "idempotency-key": reference },
        body: JSON.stringify({ reference, asset: coin.asset, chain: coin.chain, amount: Number(amountMinor) / 100, amount_currency: currency }),
      }));
    let answer: unknown;
    try {
      answer = await create();
    } catch (e) {
      if (!isLost(e)) throw e;
      answer = await create(); // same key: if the first one did go through, this returns it
    }
    const data = obj(answer);
    const amount = obj(data["amount"]);
    const id = str(data["id"]);
    const address = str(obj(data["payment"])["address"]);
    const payUnits = coinUnits(amount["pay"]);
    // Never show an address for anything but exactly what was asked.
    const asAsked =
      data["reference"] === reference && data["asset"] === coin.asset && data["chain"] === coin.chain &&
      amount["source_currency"] === currency && coinUnits(amount["source"]) === amountMinor * PER_CENT && amount["pay_unit"] === coin.asset;
    if (!id || !address || !/^[A-Za-z0-9]{20,128}$/.test(address) || !payUnits || !asAsked) throw badAnswer(200);
    return { id, address, payUnits };
  }

  return {
    provider: "ZAZAPAY",

    async requestToPay(input: RequestToPay): Promise<ProviderResult> {
      if (!input.coin) throw new ProviderError("ZAZAPAY_BAD_REQUEST", "Choose a coin and network", false);
      const { id, address, payUnits } = await createPayment(input.internalReference, input.coin, input.amountMinor, "USD");
      const coin = ZAZAPAY_COINS[input.coin];
      return { status: "PENDING", providerReference: id, failure: null, instructions: WAITING, deposit: { address, amount: coinText(payUnits) }, received: "0.00", detail: { transactionId: id, asset: coin.asset, chain: coin.chain } };
    },

    createCediPayment: ({ reference, coin, amountMinor }) => createPayment(reference, coin, amountMinor, "GHS"),

    async lookup(reference: string): Promise<ZazapayLookup> {
      const res = await get(`/tenant/payments/${encodeURIComponent(reference)}`);
      if (res.status === 404) return { id: null, status: null, confirmed: false, ended: null, receivedUnits: 0n, priceUnits: 0n, currency: null, asset: null, chain: null, creditedAt: null };
      return readLookup(reference, obj(dataOf(res)));
    },

    async balances() {
      const data = dataOf(await get("/tenant/wallets/balances"));
      return (Array.isArray(data) ? data : [data]).map(obj).flatMap((b) => {
        const asset = str(b["asset"]);
        return asset ? [{ asset, available: amountText(b["available"]), reserved: amountText(b["reserved"]) }] : [];
      });
    },

    async payouts() {
      const data = dataOf(await get("/tenant/payouts?limit=25&page=1"));
      if (!Array.isArray(data)) throw badAnswer(200);
      // The address is ours, but it is nobody's business on a screen; the transaction hash is enough to look it up.
      return data.map(obj).map((p) => {
        const fee = coinUnits(p["fee"] ?? "0");
        const transfer = coinUnits(p["transfer_fee"] ?? "0");
        const hash = str(p["tx_hash"]);
        return {
          reference: str(p["reference"]) ?? "", paymentReference: str(p["payment_reference"]), status: str(p["status"]) ?? "unknown",
          gross: amountText(p["gross"]), net: amountText(p["net"]), fees: fee === null || transfer === null ? "?" : coinText(fee + transfer),
          txHash: hash && /^[0-9a-f]{64}$/i.test(hash) ? hash : null, createdAt: str(p["created_at"]),
        };
      });
    },

    async status(reference: string): Promise<ProviderResult> {
      const res = await get(`/tenant/payments/${encodeURIComponent(reference)}`);
      // Not known to ZazaPay: nobody can have paid it. Our own time limit closes the attempt.
      if (res.status === 404) return { status: "PENDING", providerReference: reference, failure: null, instructions: WAITING, detail: { zazapayStatus: "NOT_FOUND" } };
      return readPayment(reference, obj(dataOf(res)));
    },

    /** Everything that received money, newest first, among payments created since a moment. */
    async listPaid(since: Date): Promise<{ references: string[]; complete: boolean }> {
      const references: string[] = [];
      for (let page = 1; page <= LIST_PAGES; page += 1) {
        const rows = dataOf(await get(`/tenant/payments?limit=${LIST_SIZE}&page=${page}`));
        if (!Array.isArray(rows)) throw badAnswer(200);
        for (const r of rows.map(obj)) {
          if (Date.parse(str(r["created_at"]) ?? "") < since.getTime()) return { references, complete: true };
          const reference = str(r["reference"]);
          if (reference && (r["status"] === "confirmed" || r["status"] === "underpaid" || (coinUnits(r["received_amount"] ?? "0") ?? 0n) > 0n)) references.push(reference);
        }
        if (rows.length < LIST_SIZE) return { references, complete: true };
      }
      return { references, complete: false };
    },
  };
}

/* ------------------------------------------------------------------ *
 * Webhook signatures
 * ------------------------------------------------------------------ */

export const ZAZAPAY_TOLERANCE_SECONDS = 300;

/** Hex HMAC-SHA256 of `<timestamp>.<body>` with the webhook secret. An old message is refused, so a copy cannot be replayed. */
export function verifyZazapaySignature(secret: string, rawBody: string, header: (name: string) => string | null, nowMs = Date.now()): boolean {
  const timestamp = header("x-zazapay-timestamp") ?? "";
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowMs / 1000 - Number(timestamp)) > ZAZAPAY_TOLERANCE_SECONDS) return false;
  const given = Buffer.from((header("x-zazapay-signature") ?? "").toLowerCase(), "utf8");
  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
