/**
 * PayPal, through the Orders v2 API.
 *
 * The customer pays on PayPal's own page, so card numbers and wallet details never reach this server. Two pages:
 *   - "paypal": a PayPal balance, or Visa and other cards on PayPal's page. Approving takes nothing yet: the money only
 *               moves when this server calls `capture`, so a payment we closed can never be collected.
 *   - "crypto": PayPal's Pay with Crypto. PayPal converts the coins and collects US dollars by itself as soon as the
 *               customer approves (it supports no separate capture), and it has no call to close the page. A payment that
 *               arrives after we gave up on it is therefore sent to a person to review, never applied silently.
 *
 * Nothing in a callback is trusted: PayPal is asked whether it sent it, then the order is read back from PayPal.
 * Docs: developer.paypal.com/docs/api/orders/v2 and developer.paypal.com/api/orders-v2/crypto
 */
import { createHash } from "node:crypto";
import { minorToDecimalString } from "@lazaada/shared";
import type { PayPalConfig } from "../config.js";
import { ProviderError, type HttpFn, type HttpResponse, type ProviderClient, type ProviderResult, type RequestToPay } from "./types.js";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

function readJson(res: HttpResponse): Json {
  try {
    const body = JSON.parse(res.body) as unknown;
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return body as Json;
  } catch {
    // fall through
  }
  throw new ProviderError("PAYPAL_BAD_RESPONSE", "PayPal sent an answer we could not read", true, res.status);
}

/** "45.99" -> 4599n. Anything that is not a plain two-decimal amount is refused rather than rounded. */
export function paypalAmountToMinor(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(value);
  return m ? BigInt(m[1] ?? "0") * 100n + BigInt((m[2] ?? "").padEnd(2, "0")) : null;
}

/** The short code PayPal uses for what went wrong, e.g. INSTRUMENT_DECLINED. Empty when the body says nothing. */
function issueOf(res: HttpResponse): string {
  try {
    const body = obj(JSON.parse(res.body));
    return str(list(body["details"])[0]?.["issue"]) ?? str(body["name"]) ?? "";
  } catch {
    return "";
  }
}

function paypalError(res: HttpResponse): ProviderError {
  if (res.status === 401 || res.status === 403) {
    // Wrong or revoked credentials, or a feature the account may not use. An operator reads the code; a customer sees this text.
    return new ProviderError("PAYPAL_AUTH", "PayPal payments are temporarily unavailable", false, res.status);
  }
  return new ProviderError(issueOf(res) || "PAYPAL_ERROR", "PayPal could not process this payment right now", res.status >= 500 || res.status === 429, res.status);
}

/* ------------------------------------------------------------------ *
 * Access tokens: one per set of credentials, reused until shortly before it runs out.
 * ------------------------------------------------------------------ */

const tokens = new Map<string, { token: string; until: number }>();
const tokenKey = (cfg: PayPalConfig): string => createHash("sha256").update(`${cfg.baseUrl}|${cfg.clientId}|${cfg.clientSecret}`).digest("hex");

async function accessToken(cfg: PayPalConfig, http: HttpFn): Promise<string> {
  const key = tokenKey(cfg);
  const cached = tokens.get(key);
  if (cached && cached.until > Date.now()) return cached.token;
  const res = await http(`${cfg.baseUrl}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: "grant_type=client_credentials",
  });
  if (res.status < 200 || res.status >= 300) throw paypalError(res);
  const body = readJson(res);
  const token = str(body["access_token"]);
  if (!token) throw new ProviderError("PAYPAL_BAD_RESPONSE", "PayPal sent an answer we could not read", true, res.status);
  const seconds = typeof body["expires_in"] === "number" ? body["expires_in"] : 0;
  tokens.set(key, { token, until: Date.now() + Math.max(0, seconds - 60) * 1000 });
  return token;
}

/** One authorised call. A token PayPal has dropped early is replaced once. */
async function call(cfg: PayPalConfig, http: HttpFn, method: "GET" | "POST", path: string, body?: string, extra: Record<string, string> = {}): Promise<HttpResponse> {
  const send = async (): Promise<HttpResponse> =>
    http(`${cfg.baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${await accessToken(cfg, http)}`, "content-type": "application/json", accept: "application/json", ...extra },
      ...(body !== undefined ? { body } : {}),
    });
  const first = await send();
  if (first.status !== 401) return first;
  tokens.delete(tokenKey(cfg));
  return send();
}

/* ------------------------------------------------------------------ *
 * Reading an order
 * ------------------------------------------------------------------ */

const waiting = (reference: string, instructions: string, detail: Json, more: Partial<ProviderResult> = {}): ProviderResult => ({
  status: "PENDING", providerReference: reference, failure: null, instructions, detail, ...more,
});
const refused = (reference: string, code: string, message: string, detail: Json): ProviderResult => ({
  status: "FAILED", providerReference: reference, failure: { code, message }, instructions: null, detail,
});
const FINISH = "Finish paying on PayPal's secure page.";

/** Turns an order PayPal sent back into our result. Only a COMPLETED capture, with its amount, counts as money received. */
function readOrder(reference: string, order: Json, testMode: boolean): ProviderResult {
  const orderStatus = str(order["status"]);
  const unit = list(order["purchase_units"])[0] ?? {};
  // A declined capture can be followed by a good one on the same order, so look for money first.
  const captures = list(obj(unit["payments"])["captures"]);
  const capture = captures.find((c) => c["status"] === "COMPLETED" || c["status"] === "PARTIALLY_REFUNDED") ?? captures.at(-1) ?? {};
  const captureStatus = str(capture["status"]);
  const detail: Json = { orderStatus, captureStatus, captureId: str(capture["id"]), testMode };

  if (captureStatus === "COMPLETED" || captureStatus === "PARTIALLY_REFUNDED") {
    const amount = obj(capture["amount"]);
    const amountMinor = paypalAmountToMinor(amount["value"]);
    const currency = str(amount["currency_code"]);
    // Paid, but with no readable amount: keep waiting rather than guess what was collected.
    if (amountMinor === null || !currency) return waiting(reference, "PayPal is confirming your payment.", detail, { inFlight: true });
    return { status: "SUCCEEDED", providerReference: reference, failure: null, instructions: null, detail, collected: { amountMinor, currency: currency.toUpperCase() } };
  }
  if (captureStatus === "PENDING") {
    return waiting(reference, "PayPal is checking your payment. This can take a while; your order updates by itself.", { ...detail, reason: str(obj(capture["status_details"])["reason"]) }, { inFlight: true });
  }
  if (captureStatus === "DECLINED" || captureStatus === "FAILED") return refused(reference, "PAYMENT_DECLINED", "PayPal could not take the payment. Try again or pay another way.", detail);
  if (captureStatus === "REFUNDED") return refused(reference, "PAYMENT_REFUNDED", "PayPal returned this payment", detail);
  if (orderStatus === "VOIDED") return refused(reference, "ORDER_VOIDED", "This PayPal payment was closed before it was paid", detail);
  if (orderStatus === "APPROVED") return waiting(reference, "PayPal is confirming your payment.", detail, { readyToCapture: true });
  if (orderStatus === "COMPLETED") return waiting(reference, "PayPal is confirming your payment.", detail, { inFlight: true });
  // PayPal reports why a crypto payment did not go through here and leaves the order open, so the customer may try again.
  if (list(unit["most_recent_errors"]).length > 0) return waiting(reference, "PayPal could not complete that payment. Try again, or cancel it and pay another way.", detail);
  return waiting(reference, FINISH, detail);
}

/** Answers that mean "not now", where asking again later settles it. */
const BUSY = new Set(["PREVIOUS_REQUEST_IN_PROGRESS", "RESOURCE_CONFLICT", "DUPLICATE_REQUEST_ID", "ORDER_ALREADY_CAPTURED"]);
/** The customer has not (or no longer) approved: nothing was taken, and they can still go back and approve. */
const NOT_APPROVED = new Set(["ORDER_NOT_APPROVED", "PAYER_ACTION_REQUIRED"]);

export function createPayPalClient(cfg: PayPalConfig, http: HttpFn): ProviderClient {
  const read = async (reference: string): Promise<ProviderResult> => {
    const res = await call(cfg, http, "GET", `/v2/checkout/orders/${encodeURIComponent(reference)}`);
    // PayPal forgets an order nobody paid. Our own time limit closes the attempt; it is not proof of a failed payment.
    if (res.status === 404) return waiting(reference, FINISH, { orderStatus: "NOT_FOUND", testMode: cfg.testMode });
    if (res.status < 200 || res.status >= 300) throw paypalError(res);
    return readOrder(reference, readJson(res), cfg.testMode);
  };

  return {
    provider: "PAYPAL",

    async requestToPay(input: RequestToPay): Promise<ProviderResult> {
      const h = input.hosted;
      if (!h) throw new ProviderError("PAYPAL_BAD_REQUEST", "A PayPal payment needs a return address", false);
      const crypto = h.method === "crypto";
      if (crypto && !cfg.cryptoEnabled) throw new ProviderError("PAYPAL_CRYPTO_OFF", "Crypto payments are not switched on", false);
      if (crypto && !h.customer) throw new ProviderError("PAYPAL_BAD_REQUEST", "A crypto payment needs the customer's name", false);
      if (input.amountMinor <= 0n) throw new ProviderError("PAYPAL_AMOUNT", "That amount cannot be paid with PayPal", false);

      const body = {
        intent: "CAPTURE",
        // Required for crypto: PayPal collects the money itself once the customer approves.
        ...(crypto ? { processing_instruction: "ORDER_COMPLETE_ON_PAYMENT_APPROVAL" } : {}),
        purchase_units: [
          {
            description: input.description,
            custom_id: h.attemptId,
            // Unique per attempt. PayPal refuses a second payment under the same invoice id.
            invoice_id: input.internalReference,
            amount: { currency_code: "USD", value: minorToDecimalString(input.amountMinor, 2) },
          },
        ],
        payment_source: crypto
          ? {
              crypto: {
                country_code: "US",
                name: { given_name: h.customer?.givenName, surname: h.customer?.surname },
                experience_context: { locale: "en-US", return_url: h.successUrl, cancel_url: h.cancelUrl },
              },
            }
          : {
              paypal: {
                experience_context: {
                  brand_name: "Lazaada",
                  locale: "en-US",
                  user_action: "PAY_NOW",
                  shipping_preference: "NO_SHIPPING",
                  // No bank transfers that clear days later: paid means paid.
                  payment_method_preference: "IMMEDIATE_PAYMENT_REQUIRED",
                  return_url: h.successUrl,
                  cancel_url: h.cancelUrl,
                },
              },
            },
      };
      const res = await call(cfg, http, "POST", "/v2/checkout/orders", JSON.stringify(body), { "paypal-request-id": input.referenceId });
      if (res.status < 200 || res.status >= 300) throw paypalError(res);
      const order = readJson(res);
      const id = str(order["id"]);
      const links = list(order["links"]);
      const url = str((links.find((l) => l["rel"] === "payer-action") ?? links.find((l) => l["rel"] === "approve"))?.["href"]);
      if (!id || !url) throw new ProviderError("PAYPAL_BAD_RESPONSE", "PayPal did not return a payment page", true, res.status);
      return {
        status: "PENDING",
        providerReference: id,
        failure: null,
        redirectUrl: url,
        instructions: crypto ? "Finish the crypto payment on PayPal's secure page." : FINISH,
        detail: { method: h.method, testMode: cfg.testMode },
      };
    },

    status: read,

    async capture(reference: string): Promise<ProviderResult> {
      // The same request id every time, so a retry after a timeout returns the first answer instead of charging again.
      const res = await call(cfg, http, "POST", `/v2/checkout/orders/${encodeURIComponent(reference)}/capture`, "{}", {
        "paypal-request-id": `${reference}-capture`,
        prefer: "return=representation",
      });
      if (res.status >= 200 && res.status < 300) {
        const result = readOrder(reference, readJson(res), cfg.testMode);
        // PayPal accepted the capture, so from here the money is moving even if the answer did not include its details.
        return result.status === "PENDING" ? { ...result, readyToCapture: false, inFlight: true } : result;
      }
      const issue = issueOf(res);
      if (BUSY.has(issue) || res.status === 409) {
        const now = await read(reference);
        return now.status === "PENDING" ? { ...now, readyToCapture: false, inFlight: true } : now;
      }
      if (NOT_APPROVED.has(issue)) return waiting(reference, FINISH, { issue, testMode: cfg.testMode });
      if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) throw paypalError(res);
      return refused(
        reference,
        issue || "PAYMENT_DECLINED",
        issue === "INSTRUMENT_DECLINED" ? "Your card or bank declined the payment. Try again with another one." : "PayPal could not take the payment. Try again or pay another way.",
        { issue, testMode: cfg.testMode },
      );
    },
  };
}

/* ------------------------------------------------------------------ *
 * Webhook verification
 * ------------------------------------------------------------------ */

const SIGNATURE_HEADERS = {
  auth_algo: "paypal-auth-algo",
  cert_url: "paypal-cert-url",
  transmission_id: "paypal-transmission-id",
  transmission_sig: "paypal-transmission-sig",
  transmission_time: "paypal-transmission-time",
} as const;

/** Only PayPal's own hosts may be named as the certificate's home. */
function isPayPalUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && (u.hostname === "paypal.com" || u.hostname.endsWith(".paypal.com"));
  } catch {
    return false;
  }
}

/**
 * Asks PayPal whether it really sent this callback. Throws when PayPal cannot be asked, so the caller answers 5xx and the
 * callback is delivered again. `rawBody` is passed on byte for byte, as PayPal requires.
 */
export async function verifyPayPalWebhook(cfg: PayPalConfig, http: HttpFn, rawBody: string, header: (name: string) => string | null): Promise<boolean> {
  const fields: Record<string, string> = { webhook_id: cfg.webhookId };
  for (const [field, name] of Object.entries(SIGNATURE_HEADERS)) {
    const value = header(name);
    if (!value || value.length > 2000) return false;
    fields[field] = value;
  }
  if (!isPayPalUrl(fields["cert_url"] ?? "")) return false;
  try {
    // A body that is not one complete JSON value could smuggle extra fields into the question below.
    JSON.parse(rawBody);
  } catch {
    return false;
  }
  const question = `${JSON.stringify(fields).slice(0, -1)},"webhook_event":${rawBody}}`;
  const res = await call(cfg, http, "POST", "/v1/notifications/verify-webhook-signature", question);
  if (res.status === 400 || res.status === 422) return false; // PayPal could not even read the signature
  if (res.status < 200 || res.status >= 300) throw paypalError(res);
  return readJson(res)["verification_status"] === "SUCCESS";
}
