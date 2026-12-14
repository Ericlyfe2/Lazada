/**
 * Paystack, through a transaction the customer pays on Paystack's own page (cards, mobile money and whatever else the
 * account has switched on). Card and wallet numbers never reach this server.
 *
 * Two things differ from the other hosted providers:
 *   - A Ghanaian Paystack account can only charge Ghana cedis. The amount to charge and its currency are therefore worked
 *     out beforehand (see ../paystackCharge.ts), stored on the attempt, and what Paystack reports must match them exactly.
 *   - Paystack collects by itself and has no call to close a page, so a payment that arrives after we gave up on it is
 *     sent to a person to review.
 *
 * API: github.com/PaystackOSS/openapi. Amounts are whole numbers of the smallest unit (pesewas, cents).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PaystackConfig } from "../config.js";
import { ProviderError, type HttpFn, type HttpResponse, type ProviderClient, type ProviderResult, type RequestToPay } from "./types.js";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const whole = (v: unknown): bigint | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null);

/**
 * Paystack transaction ids are unsigned 64-bit numbers, and JavaScript silently rounds the long ones to another id. Those
 * are read as text instead.
 */
export const parsePaystack = (text: string): unknown => JSON.parse(text.replace(/"id"\s*:\s*(\d{16,})/g, '"id":"$1"'));

function bodyOf(res: HttpResponse): Json | null {
  try {
    return obj(parsePaystack(res.body));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * Rate limits. Paystack answers 429 and says when its window ends; until then nothing more is sent to that endpoint.
 * ------------------------------------------------------------------ */

type Endpoint = "initialize" | "verify" | "list";
const pausedUntil = new Map<string, number>();
const MAX_PAUSE_MS = 120_000;

/** `x-ratelimit-reset` is in seconds: how long to wait, or (a large number) the moment the window ends. */
export function pauseFor(reset: string | undefined, nowMs = Date.now()): number {
  const n = Number(reset);
  if (!reset || !Number.isFinite(n) || n < 0) return 30_000;
  const ms = n > 1_000_000_000 ? n * 1000 - nowMs : n * 1000;
  return Math.min(Math.max(ms, 1000), MAX_PAUSE_MS);
}

const MODE_KEY = (cfg: PaystackConfig, e: Endpoint): string => `${cfg.baseUrl}|${cfg.testMode ? "test" : "live"}|${e}`;
const BUSY = new ProviderError("PAYSTACK_RATE_LIMITED", "Paystack is busy right now. Try again in a minute.", true, 429);

async function call(cfg: PaystackConfig, http: HttpFn, endpoint: Endpoint, method: "GET" | "POST", path: string, body?: string): Promise<HttpResponse> {
  const key = MODE_KEY(cfg, endpoint);
  if ((pausedUntil.get(key) ?? 0) > Date.now()) throw BUSY;
  const res = await http(`${cfg.baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${cfg.secretKey}`, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body } : {}),
  });
  if (res.status === 429) {
    pausedUntil.set(key, Date.now() + pauseFor(res.headers["x-ratelimit-reset"]));
    throw BUSY;
  }
  return res;
}

function paystackError(res: HttpResponse): ProviderError {
  // A wrong key, or an address missing from the key's allowlist. An operator reads the code; a customer sees this text.
  if (res.status === 401 || res.status === 403) return new ProviderError("PAYSTACK_AUTH", "Paystack payments are temporarily unavailable", false, res.status);
  return new ProviderError(str(bodyOf(res)?.["code"]) ?? "PAYSTACK_ERROR", "Paystack could not process this payment right now", res.status >= 500, res.status);
}

const FINISH = "Finish paying on Paystack's secure page.";
/** A payment Paystack still calls "pending" after this long is treated as unpaid; if it succeeds later it goes to review. */
const IN_FLIGHT_LIMIT_MS = 24 * 60 * 60_000;

/** Turns a verified transaction into our result. Only "success", with its amount and currency, counts as money received. */
function readTransaction(reference: string, data: Json, testMode: boolean): ProviderResult {
  if (data["reference"] !== reference) throw new ProviderError("PAYSTACK_BAD_RESPONSE", "Paystack sent an answer we could not read", true, 200);
  const status = str(data["status"]);
  const id = typeof data["id"] === "number" || typeof data["id"] === "string" ? String(data["id"]) : null;
  const detail: Json = { paystackStatus: status, transactionId: id, channel: str(data["channel"]), gatewayResponse: str(data["gateway_response"]), testMode };
  const waiting = (instructions: string, more: Partial<ProviderResult> = {}): ProviderResult => ({ status: "PENDING", providerReference: reference, failure: null, instructions, detail, ...more });

  switch (status) {
    case "success": {
      const amount = whole(data["amount"]);
      const currency = str(data["currency"]);
      if (amount === null || !currency) return waiting("Paystack is confirming your payment.", { inFlight: true });
      // When the account passes Paystack's fee on to the customer, `amount` is the asked amount plus exactly that fee.
      const asked = whole(data["requested_amount"]);
      const fees = whole(data["fees"]);
      const feeOnTop = asked !== null && fees !== null && fees > 0n && amount === asked + fees;
      return {
        status: "SUCCEEDED",
        providerReference: reference,
        failure: null,
        instructions: null,
        detail: feeOnTop ? { ...detail, customerPaidFee: fees.toString() } : detail,
        collected: { amountMinor: feeOnTop ? asked : amount, currency: currency.toUpperCase() },
      };
    }
    case "reversed":
      return { status: "FAILED", providerReference: reference, failure: { code: "PAYMENT_REVERSED", message: "This payment was returned" }, instructions: null, detail };
    case "pending":
    case "processing":
    case "queued": {
      const created = Date.parse(str(data["created_at"]) ?? "");
      return waiting("Paystack is confirming your payment. Your order updates by itself.", { inFlight: !(Date.now() - created > IN_FLIGHT_LIMIT_MS) });
    }
    case "failed":
      // One card or wallet was refused. It is not final for us: they may try another on the same page, or cancel.
      return waiting("That payment did not go through. Try again, or cancel it and pay another way.");
    default:
      // "abandoned" is Paystack's word for "not paid yet", "ongoing" for a customer in the middle of paying.
      return waiting(FINISH);
  }
}

/** The daily look back reads at most this many payments, so it always ends. */
const LIST_SIZE = 100;
const LIST_PAGES = 20;

export function createPaystackClient(cfg: PaystackConfig, http: HttpFn): ProviderClient {
  return {
    provider: "PAYSTACK",

    async requestToPay(input: RequestToPay): Promise<ProviderResult> {
      const h = input.hosted;
      if (!h || !input.charge || !h.email) throw new ProviderError("PAYSTACK_BAD_REQUEST", "A Paystack payment needs an email, a return address and an amount", false);
      const res = await call(cfg, http, "initialize", "POST", "/transaction/initialize", JSON.stringify({
        email: h.email,
        // The API reference asks for text here, in the smallest unit.
        amount: input.charge.amountMinor.toString(),
        currency: input.charge.currency,
        // Ours, and unique per attempt: Paystack refuses a second transaction under the same reference.
        reference: input.internalReference,
        callback_url: h.successUrl,
        metadata: JSON.stringify({ attempt_id: h.attemptId, order_id: h.orderId, cancel_action: h.cancelUrl }),
      }));
      const body = bodyOf(res);
      if (res.status < 200 || res.status >= 300 || body?.["status"] !== true) throw paystackError(res);
      const data = obj(body["data"]);
      const url = str(data["authorization_url"]);
      if (!url || data["reference"] !== input.internalReference) throw new ProviderError("PAYSTACK_BAD_RESPONSE", "Paystack did not return a payment page", true, res.status);
      return { status: "PENDING", providerReference: input.internalReference, failure: null, redirectUrl: url, instructions: FINISH, detail: { currency: input.charge.currency, testMode: cfg.testMode } };
    },

    async status(reference: string): Promise<ProviderResult> {
      let res: HttpResponse;
      try {
        res = await call(cfg, http, "verify", "GET", `/transaction/verify/${encodeURIComponent(reference)}`);
      } catch (e) {
        // Told to slow down: we do not know, and must not act as if it were unpaid.
        if (e === BUSY) return { status: "PENDING", providerReference: reference, failure: null, instructions: "We are checking your payment with Paystack.", detail: { rateLimited: true }, inFlight: true, unsure: true };
        throw e;
      }
      const body = bodyOf(res);
      // Paystack does not know the reference: nobody can have paid it. Our own time limit closes the attempt.
      if (res.status === 404 || str(body?.["code"]) === "transaction_not_found") {
        return { status: "PENDING", providerReference: reference, failure: null, instructions: FINISH, detail: { paystackStatus: "NOT_FOUND", testMode: cfg.testMode } };
      }
      if (res.status < 200 || res.status >= 300) throw paystackError(res);
      if (body?.["status"] !== true) throw new ProviderError("PAYSTACK_BAD_RESPONSE", "Paystack sent an answer we could not read", true, res.status);
      return readTransaction(reference, obj(body["data"]), cfg.testMode);
    },

    async listPaid(since: Date): Promise<{ references: string[]; complete: boolean }> {
      const references: string[] = [];
      for (let page = 1; page <= LIST_PAGES; page += 1) {
        const query = new URLSearchParams({ status: "success", from: since.toISOString(), perPage: String(LIST_SIZE), page: String(page) });
        const res = await call(cfg, http, "list", "GET", `/transaction?${query.toString()}`);
        const body = bodyOf(res);
        if (res.status < 200 || res.status >= 300) throw paystackError(res);
        if (body?.["status"] !== true || !Array.isArray(body["data"])) throw new ProviderError("PAYSTACK_BAD_RESPONSE", "Paystack sent an answer we could not read", true, res.status);
        const rows = body["data"].map(obj);
        for (const r of rows) {
          const reference = str(r["reference"]);
          if (reference && r["status"] === "success") references.push(reference);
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

export const PAYSTACK_TOLERANCE_SECONDS = 300;
const hmac = (key: string, text: string): string => createHmac("sha512", key).update(text).digest("hex");
export const paystackSignature = (secretKey: string, rawBody: string): string => hmac(secretKey, rawBody);
export const paystackSignatureV1 = (webhookSecret: string, timestamp: number, rawBody: string): string => hmac(webhookSecret, `${timestamp}.${rawBody}`);

function same(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Paystack signs callbacks in one of two ways:
 *   - with a webhook signing secret (whsec_...), `Paystack-Signature: t=<unix>,v1=<key id>:<hex>[,v1=...]` over
 *     `<t>.<body>`. It carries a time, so an old copy is refused.
 *   - with the account's secret key, `x-paystack-signature: <hex>` over the body.
 * Once a signing secret is configured only the first is accepted.
 */
export function verifyPaystackSignature(cfg: Pick<PaystackConfig, "secretKey" | "webhookSecret">, rawBody: string, header: (name: string) => string | null, nowMs = Date.now()): boolean {
  if (!cfg.webhookSecret) {
    const legacy = header("x-paystack-signature");
    return legacy !== null && same(legacy.toLowerCase(), paystackSignature(cfg.secretKey, rawBody));
  }
  let t = NaN;
  const given: string[] = [];
  for (const part of (header("paystack-signature") ?? "").slice(0, 4000).split(",")) {
    const eq = part.indexOf("=");
    const [name, value] = [part.slice(0, eq).trim(), part.slice(eq + 1).trim()];
    if (name === "t") t = Number(value);
    else if (name === "v1") given.push(value.slice(value.lastIndexOf(":") + 1).toLowerCase());
  }
  if (!Number.isInteger(t) || Math.abs(nowMs / 1000 - t) > PAYSTACK_TOLERANCE_SECONDS) return false;
  const expected = paystackSignatureV1(cfg.webhookSecret, t, rawBody);
  return given.some((g) => same(g, expected));
}
