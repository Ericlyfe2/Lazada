/**
 * Stripe, through Checkout Sessions.
 *
 * The customer pays on Stripe's own page, so card numbers and wallet details never reach this server (PCI scope stays
 * at SAQ A). Two payment pages are supported:
 *   - "card":   cards plus the wallets Stripe turns on for them (Apple Pay, Google Pay).
 *   - "crypto": Stripe's stablecoin payment method (USDC, and the other stablecoins Stripe supports). It needs Crypto to
 *               be approved for the Stripe account, so it is only offered when STRIPE_CRYPTO_ENABLED is set.
 * Stripe does not take arbitrary coins (no BTC/ETH/etc.); only stablecoins priced in US dollars.
 *
 * The API is called directly over HTTPS with form encoding, like the other providers. Nothing here is trusted from a
 * webhook: the session is read back from Stripe before any money is recorded.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { StripeConfig } from "../config.js";
import { ProviderError, type HttpFn, type HttpResponse, type ProviderClient, type ProviderResult, type RequestToPay } from "./types.js";

/** Stripe refuses a Checkout Session that lives less than 30 minutes or more than 24 hours. */
export const STRIPE_MIN_SESSION_MINUTES = 30;
export const STRIPE_MAX_SESSION_MINUTES = 24 * 60;

type FormValue = string | number | boolean | FormValue[] | { [key: string]: FormValue | undefined };

/** Stripe's nested form encoding: `a[b][0]=c`. Undefined values are skipped. */
export function encodeForm(value: { [key: string]: FormValue | undefined }): string {
  const pairs: string[] = [];
  const walk = (key: string, v: FormValue | undefined): void => {
    if (v === undefined) return;
    if (Array.isArray(v)) v.forEach((item, i) => walk(`${key}[${i}]`, item));
    else if (typeof v === "object") for (const [k, inner] of Object.entries(v)) walk(`${key}[${k}]`, inner);
    else pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  };
  for (const [k, v] of Object.entries(value)) walk(k, v);
  return pairs.join("&");
}

interface StripeSession {
  id?: unknown;
  url?: unknown;
  status?: unknown;
  payment_status?: unknown;
  amount_total?: unknown;
  currency?: unknown;
  payment_intent?: unknown;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** Turns a Stripe error body into a ProviderError that never repeats anything sensitive. */
function stripeError(res: HttpResponse): ProviderError {
  let code = "STRIPE_ERROR";
  let message = `Stripe responded with HTTP ${res.status}`;
  try {
    const body = JSON.parse(res.body) as { error?: { code?: unknown; message?: unknown; type?: unknown } };
    const c = str(body.error?.code) ?? str(body.error?.type);
    const m = str(body.error?.message);
    if (c) code = c;
    if (m) message = m;
  } catch {
    // not JSON: the status line is all we can say
  }
  if (res.status === 401 || res.status === 403) {
    // A wrong or revoked key. The customer must not see key fragments, and an operator reads the code.
    return new ProviderError("STRIPE_AUTH", "Card payments are temporarily unavailable", false, res.status);
  }
  return new ProviderError(code, message, res.status >= 500 || res.status === 429, res.status);
}

function readSession(res: HttpResponse): StripeSession {
  try {
    const body = JSON.parse(res.body) as unknown;
    if (typeof body === "object" && body !== null) return body as StripeSession;
  } catch {
    // fall through
  }
  throw new ProviderError("STRIPE_BAD_RESPONSE", "Stripe sent an answer we could not read", true, res.status);
}

export function createStripeClient(cfg: StripeConfig, http: HttpFn): ProviderClient {
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${cfg.secretKey}`,
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
    ...extra,
  });

  return {
    provider: "STRIPE",

    async requestToPay(input: RequestToPay): Promise<ProviderResult> {
      const h = input.hosted;
      if (!h) throw new ProviderError("STRIPE_BAD_REQUEST", "A Stripe payment needs a return address", false);
      if (h.method === "crypto" && !cfg.cryptoEnabled) {
        throw new ProviderError("STRIPE_CRYPTO_OFF", "Crypto payments are not switched on", false);
      }
      if (input.amountMinor <= 0n || input.amountMinor > 99_999_999n) {
        throw new ProviderError("STRIPE_AMOUNT", "That amount cannot be paid by card", false);
      }
      const minutes = (h.expiresAt.getTime() - Date.now()) / 60_000;
      const expiresAt = Math.floor((Date.now() + Math.min(Math.max(minutes, STRIPE_MIN_SESSION_MINUTES + 1), STRIPE_MAX_SESSION_MINUTES - 1) * 60_000) / 1000);
      const body = encodeForm({
        mode: "payment",
        payment_method_types: h.method === "crypto" ? ["crypto"] : ["card"],
        line_items: [
          {
            quantity: 1,
            price_data: { currency: "usd", unit_amount: Number(input.amountMinor), product_data: { name: input.description } },
          },
        ],
        client_reference_id: input.internalReference,
        success_url: h.successUrl,
        cancel_url: h.cancelUrl,
        expires_at: expiresAt,
        metadata: { attempt_id: h.attemptId, order_id: h.orderId, reference: input.internalReference },
        payment_intent_data: { description: input.description, metadata: { attempt_id: h.attemptId, order_id: h.orderId } },
      });
      // The idempotency key makes a retry after a timeout return the same session instead of creating a second.
      const res = await http(`${cfg.baseUrl}/v1/checkout/sessions`, {
        method: "POST",
        headers: headers({ "idempotency-key": input.referenceId }),
        body,
      });
      if (res.status < 200 || res.status >= 300) throw stripeError(res);
      const session = readSession(res);
      const id = str(session.id);
      const url = str(session.url);
      if (!id || !url) throw new ProviderError("STRIPE_BAD_RESPONSE", "Stripe did not return a payment page", true, res.status);
      return {
        status: "PENDING",
        providerReference: id,
        failure: null,
        redirectUrl: url,
        instructions: h.method === "crypto" ? "Finish the stablecoin payment on Stripe's secure page." : "Finish paying on Stripe's secure page.",
        detail: { method: h.method, testMode: cfg.testMode },
      };
    },

    async status(providerReference: string): Promise<ProviderResult> {
      const res = await http(`${cfg.baseUrl}/v1/checkout/sessions/${encodeURIComponent(providerReference)}?expand[]=payment_intent`, {
        method: "GET",
        headers: headers(),
      });
      if (res.status < 200 || res.status >= 300) throw stripeError(res);
      const session = readSession(res);
      const sessionStatus = str(session.status); // open | complete | expired
      const paymentStatus = str(session.payment_status); // paid | unpaid | no_payment_required
      const intent = typeof session.payment_intent === "object" && session.payment_intent !== null ? (session.payment_intent as { id?: unknown; status?: unknown }) : null;
      const intentStatus = str(intent?.status);
      const detail = { sessionStatus, paymentStatus, intentStatus, testMode: cfg.testMode };
      const amount = typeof session.amount_total === "number" && Number.isInteger(session.amount_total) ? BigInt(session.amount_total) : null;
      const currency = str(session.currency);

      if (paymentStatus === "paid") {
        // `paid` with no amount would be unverifiable; treat it as not yet confirmed rather than guess.
        if (amount === null || !currency) return { status: "PENDING", providerReference, failure: null, instructions: null, detail };
        return {
          status: "SUCCEEDED",
          // The session id stays the reference (it is what we look the attempt up by); the charge is kept in the audit detail.
          providerReference,
          failure: null,
          instructions: null,
          detail: { ...detail, paymentIntent: str(intent?.id) },
          collected: { amountMinor: amount, currency: currency.toUpperCase() },
        };
      }
      if (sessionStatus === "expired") {
        return { status: "FAILED", providerReference, failure: { code: "SESSION_EXPIRED", message: "The payment page expired before it was paid" }, instructions: null, detail };
      }
      // Paid later by a delayed method and then refused (a bank debit that bounced, a transfer that never arrived).
      if (intentStatus === "canceled" || (sessionStatus === "complete" && intentStatus === "requires_payment_method")) {
        return { status: "FAILED", providerReference, failure: { code: "PAYMENT_FAILED", message: "The payment was not completed" }, instructions: null, detail };
      }
      return {
        status: "PENDING",
        providerReference,
        failure: null,
        instructions: sessionStatus === "complete" ? "Stripe is confirming your payment. This can take a few minutes." : "Finish paying on Stripe's secure page.",
        detail,
        redirectUrl: sessionStatus === "open" ? str(session.url) : null,
      };
    },

    async cancel(providerReference: string): Promise<void> {
      const res = await http(`${cfg.baseUrl}/v1/checkout/sessions/${encodeURIComponent(providerReference)}/expire`, {
        method: "POST",
        headers: headers(),
        body: "",
      });
      if (res.status < 200 || res.status >= 300) throw stripeError(res);
    },
  };
}

/* ------------------------------------------------------------------ *
 * Webhook signature (Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>])
 * ------------------------------------------------------------------ */

export const STRIPE_TOLERANCE_SECONDS = 300;

export function stripeSignature(secret: string, timestamp: number, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

/**
 * Checks the signature over the exact bytes Stripe sent, and refuses anything older (or newer) than five minutes so a
 * captured request cannot be replayed later. Several v1 values are allowed because Stripe sends two while a secret rolls.
 */
export function verifyStripeSignature(rawBody: string, header: string | null, secret: string | null, nowMs = Date.now()): boolean {
  if (!secret || !header) return false;
  let timestamp: number | null = null;
  const candidates: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") timestamp = Number(value);
    else if (key === "v1") candidates.push(value);
  }
  if (timestamp === null || !Number.isInteger(timestamp) || candidates.length === 0) return false;
  if (Math.abs(nowMs / 1000 - timestamp) > STRIPE_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(stripeSignature(secret, timestamp, rawBody), "utf8");
  return candidates.some((c) => {
    const got = Buffer.from(c, "utf8");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}
