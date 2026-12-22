import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { PaymentProvider } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { paymentConfig } from "./config.js";
import { clientFor, healthFor } from "./registry.js";
import { applyProviderResult, attemptForCallback, noteOnAttempt, syncAttempt } from "./service.js";
import { depositForCallback, noteOnDeposit, syncDeposit } from "../members/deposits.js";
import { verifyPayPalWebhook } from "./providers/paypal.js";
import { httpFetch } from "./providers/types.js";
import { parsePaystack, verifyPaystackSignature } from "./providers/paystack.js";
import { verifyStripeSignature } from "./providers/stripe.js";
import { verifyZazapaySignature } from "./providers/zazapay.js";

export type WebhookOutcome = { ok: boolean; duplicate?: boolean; applied?: boolean; reason?: string };

/** Records every callback, including duplicates and bad signatures, then reports whether it is new. */
export async function recordWebhook(
  provider: PaymentProvider,
  eventId: string,
  signatureValid: boolean,
  payload: unknown,
): Promise<boolean> {
  try {
    await prisma.paymentWebhookEvent.create({
      data: {
        provider,
        eventId,
        signatureValid,
        ...(payload === undefined ? {} : { payload: payload as Prisma.InputJsonValue }),
      },
    });
    return true;
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") return false;
    throw e;
  }
}

async function finish(eventId: string, provider: PaymentProvider, outcome: string): Promise<void> {
  await prisma.paymentWebhookEvent
    .updateMany({ where: { provider, eventId }, data: { outcome, processedAt: new Date() } })
    .catch(() => undefined);
}

/**
 * MTN sends an unsigned callback. Its body is treated as a lookup key only: the attempt is found,
 * then the official status endpoint is called again and that verified answer is what settles money.
 */
export async function handleMtnCallback(body: unknown, rawBody: string): Promise<WebhookOutcome> {
  const eventId = createHash("sha256").update(rawBody).digest("hex");
  const fresh = await recordWebhook("MTN_MOMO", eventId, false, body);
  if (!fresh) return { ok: true, duplicate: true };

  const payload = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const string = (key: string): string | null => (typeof payload[key] === "string" ? (payload[key] as string) : null);
  const referenceId = string("referenceId") ?? string("financialTransactionId");
  const externalId = string("externalId");

  const attempt = await attemptForCallback("MTN_MOMO", referenceId, externalId);
  if (!attempt) {
    await finish(eventId, "MTN_MOMO", "NO_ATTEMPT");
    return { ok: true, reason: "no matching attempt" };
  }
  if (!healthFor("MTN_MOMO").available) {
    await finish(eventId, "MTN_MOMO", "PROVIDER_UNAVAILABLE");
    return { ok: true, reason: "provider unavailable" };
  }
  const client = clientFor("MTN_MOMO");
  const ref = attempt.providerReference ?? referenceId;
  if (!client || !ref) {
    await finish(eventId, "MTN_MOMO", "NO_REFERENCE");
    return { ok: true, reason: "no reference to verify" };
  }
  try {
    const result = await client.status(ref);
    await applyProviderResult(attempt.id, result, "PROVIDER");
    await finish(eventId, "MTN_MOMO", result.status);
    return { ok: true, applied: true };
  } catch {
    // Leave the webhook unprocessed so a later poll/reconcile still settles it.
    await finish(eventId, "MTN_MOMO", "STATUS_FAILED");
    return { ok: true, reason: "could not verify with provider" };
  }
}

/** The Checkout Session events that can change whether money was collected. Every other event type is acknowledged and ignored. */
const STRIPE_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
]);

/**
 * Stripe webhook. The signature over the raw body must verify (and be fresh) or nothing is read. Even then the body is
 * only a lookup key: the Checkout Session is fetched back from Stripe and that answer, with its amount, settles the order.
 *
 * `retry: true` in the outcome tells the router to answer 5xx so Stripe delivers the event again (it retries for days);
 * a duplicate that already finished is answered 200 without doing anything twice.
 */
export async function handleStripeWebhook(rawBody: string, signature: string | null): Promise<WebhookOutcome & { retry?: boolean }> {
  const cfg = paymentConfig().stripe.config;
  const valid = verifyStripeSignature(rawBody, signature, cfg?.webhookSecret ?? null);
  const parsed = safeJson(rawBody);
  const event = (typeof parsed === "object" && parsed !== null ? parsed : {}) as { id?: unknown; type?: unknown; data?: { object?: { id?: unknown; client_reference_id?: unknown } } };
  const eventId = typeof event.id === "string" && event.id.length > 0 ? event.id : createHash("sha256").update(rawBody).digest("hex");

  // Nothing is stored for a request that fails the signature: anyone can send those, so writing them would let a stranger
  // grow the table. The rate limit on the route and the 400 answer are the record.
  if (!valid) return { ok: false, reason: "invalid signature" };

  const fresh = await recordWebhook("STRIPE", eventId, true, parsed);
  if (!fresh) {
    const seen = await prisma.paymentWebhookEvent.findUnique({ where: { provider_eventId: { provider: "STRIPE", eventId } } });
    // Finished before: nothing to do. Failed to verify last time: try again now, which is what Stripe's retry is for.
    if (seen?.processedAt && seen.outcome !== "STATUS_FAILED") return { ok: true, duplicate: true };
  }

  const type = typeof event.type === "string" ? event.type : "";
  if (!STRIPE_EVENTS.has(type)) {
    await finish(eventId, "STRIPE", "IGNORED");
    return { ok: true, reason: "event type not used" };
  }
  const session = event.data?.object;
  const sessionId = typeof session?.id === "string" ? session.id : null;
  const reference = typeof session?.client_reference_id === "string" ? session.client_reference_id : null;
  const attempt = await attemptForCallback("STRIPE", sessionId, reference);
  if (!attempt || !attempt.providerReference) {
    await finish(eventId, "STRIPE", "NO_ATTEMPT");
    return { ok: true, reason: "no matching attempt" };
  }
  const client = clientFor("STRIPE");
  if (!client) {
    await finish(eventId, "STRIPE", "PROVIDER_UNAVAILABLE");
    return { ok: true, retry: true, reason: "provider unavailable" };
  }
  try {
    const result = await client.status(attempt.providerReference);
    await applyProviderResult(attempt.id, result, "PROVIDER");
    await finish(eventId, "STRIPE", result.status);
    return { ok: true, applied: true };
  } catch {
    await finish(eventId, "STRIPE", "STATUS_FAILED");
    return { ok: true, retry: true, reason: "could not verify with provider" };
  }
}

/** The PayPal events that can change whether money was collected. Every other type is acknowledged and ignored. */
const PAYPAL_EVENTS = new Set([
  "CHECKOUT.ORDER.APPROVED",
  "CHECKOUT.ORDER.COMPLETED",
  "CHECKOUT.ORDER.DECLINED",
  "PAYMENT.CAPTURE.COMPLETED",
  "PAYMENT.CAPTURE.PENDING",
  "PAYMENT.CAPTURE.DENIED",
  "PAYMENT.CAPTURE.DECLINED",
]);

/** The PayPal order an event is about: the event's own subject, or the order a capture belongs to. */
function paypalOrderId(type: string, resource: Record<string, unknown>): string | null {
  if (type.startsWith("CHECKOUT.ORDER.")) return typeof resource["id"] === "string" ? resource["id"] : null;
  const related = (resource["supplementary_data"] as { related_ids?: { order_id?: unknown } } | undefined)?.related_ids?.order_id;
  if (typeof related === "string" && related.length > 0) return related;
  const links = Array.isArray(resource["links"]) ? (resource["links"] as { rel?: unknown; href?: unknown }[]) : [];
  const up = links.find((l) => l?.rel === "up" && typeof l.href === "string")?.href as string | undefined;
  return /\/v2\/checkout\/orders\/([A-Z0-9]+)/.exec(up ?? "")?.[1] ?? null;
}

/**
 * PayPal webhook. PayPal itself is asked whether it sent this exact body; only then is anything stored or looked up. The
 * body is a lookup key: the order is read back from PayPal, and an approved one is collected here, which also covers a
 * customer who approved and then closed the browser.
 */
export async function handlePayPalWebhook(rawBody: string, header: (name: string) => string | null): Promise<WebhookOutcome & { retry?: boolean }> {
  const cfg = paymentConfig().paypal.config;
  if (!cfg) return { ok: false, reason: "not configured" };
  let genuine: boolean;
  try {
    genuine = await verifyPayPalWebhook(cfg, httpFetch, rawBody, header);
  } catch {
    return { ok: true, retry: true, reason: "could not verify with provider" };
  }
  if (!genuine) return { ok: false, reason: "invalid signature" };

  const event = (safeJson(rawBody) ?? {}) as { id?: unknown; event_type?: unknown; resource?: unknown };
  const eventId = typeof event.id === "string" && event.id.length > 0 ? event.id : createHash("sha256").update(rawBody).digest("hex");
  const type = typeof event.event_type === "string" ? event.event_type : "";
  const resource = (typeof event.resource === "object" && event.resource !== null ? event.resource : {}) as Record<string, unknown>;
  const orderId = paypalOrderId(type, resource);
  const reference = typeof resource["invoice_id"] === "string" ? resource["invoice_id"] : null;

  // PayPal puts the payer's name, email and address in the event. Only what identifies the payment is kept.
  const kept = { id: eventId, event_type: type, order_id: orderId, resource_id: typeof resource["id"] === "string" ? resource["id"] : null, status: typeof resource["status"] === "string" ? resource["status"] : null };
  const fresh = await recordWebhook("PAYPAL", eventId, true, kept);
  if (!fresh) {
    const seen = await prisma.paymentWebhookEvent.findUnique({ where: { provider_eventId: { provider: "PAYPAL", eventId } } });
    if (seen?.processedAt && seen.outcome !== "STATUS_FAILED" && seen.outcome !== "BUSY") return { ok: true, duplicate: true };
  }
  if (!PAYPAL_EVENTS.has(type)) {
    await finish(eventId, "PAYPAL", "IGNORED");
    return { ok: true, reason: "event type not used" };
  }
  const attempt = await attemptForCallback("PAYPAL", orderId, reference);
  if (!attempt || !attempt.providerReference) {
    await finish(eventId, "PAYPAL", "NO_ATTEMPT");
    return { ok: true, reason: "no matching attempt" };
  }
  try {
    const { status, busy } = await syncAttempt({ id: attempt.id, provider: attempt.provider, providerReference: attempt.providerReference });
    // The customer's own return to the shop is collecting it right now. Ask PayPal to call again in case that one stops halfway.
    await finish(eventId, "PAYPAL", busy ? "BUSY" : status);
    return busy ? { ok: true, retry: true, reason: "already being collected" } : { ok: true, applied: true };
  } catch {
    await finish(eventId, "PAYPAL", "STATUS_FAILED");
    return { ok: true, retry: true, reason: "could not verify with provider" };
  }
}

/**
 * Paystack webhook. The signature must verify or nothing is read or stored. Even then the event is only a lookup key: the
 * transaction is verified with Paystack, and that answer settles the order.
 */
export async function handlePaystackWebhook(rawBody: string, header: (name: string) => string | null): Promise<WebhookOutcome & { retry?: boolean }> {
  const cfg = paymentConfig().paystack.config;
  if (!cfg) return { ok: false, reason: "not configured" };
  if (!verifyPaystackSignature(cfg, rawBody, header)) return { ok: false, reason: "invalid signature" };

  const event = (safeJson(rawBody, parsePaystack) ?? {}) as { event?: unknown; data?: { id?: unknown; reference?: unknown; status?: unknown } };
  const type = typeof event.event === "string" ? event.event : "";
  const reference = typeof event.data?.reference === "string" ? event.data.reference : null;
  // Paystack events carry no id of their own; the body is the same every time one is delivered again.
  const eventId = createHash("sha256").update(rawBody).digest("hex");
  // The event holds the customer's email, card digits and network address. Only what identifies the payment is kept.
  const kept = { event: type, reference, transaction_id: typeof event.data?.id === "number" || typeof event.data?.id === "string" ? String(event.data.id) : null, status: typeof event.data?.status === "string" ? event.data.status : null };
  const fresh = await recordWebhook("PAYSTACK", eventId, true, kept);
  if (!fresh) {
    const seen = await prisma.paymentWebhookEvent.findUnique({ where: { provider_eventId: { provider: "PAYSTACK", eventId } } });
    if (seen?.processedAt && seen.outcome !== "STATUS_FAILED" && seen.outcome !== "BUSY") return { ok: true, duplicate: true };
  }
  if (type !== "charge.success") {
    await finish(eventId, "PAYSTACK", "IGNORED");
    return { ok: true, reason: "event type not used" };
  }
  const attempt = await attemptForCallback("PAYSTACK", reference, reference);
  if (!attempt) {
    await finish(eventId, "PAYSTACK", "NO_ATTEMPT");
    return { ok: true, reason: "no matching attempt" };
  }
  try {
    const { status, busy } = await syncAttempt({ id: attempt.id, provider: attempt.provider, providerReference: attempt.providerReference ?? attempt.internalReference });
    await finish(eventId, "PAYSTACK", busy ? "BUSY" : status);
    return busy ? { ok: true, retry: true, reason: "asked to slow down" } : { ok: true, applied: true };
  } catch {
    await finish(eventId, "PAYSTACK", "STATUS_FAILED");
    return { ok: true, retry: true, reason: "could not verify with provider" };
  }
}

/**
 * ZazaPay webhook. The signature must verify and be fresh, or nothing is read or stored. A payment event is only a lookup key:
 * the payment is read back from ZazaPay. A payout event changes no order; it is written into the payment's history, so the
 * shop can see what reached its wallet.
 */
export async function handleZazapayWebhook(rawBody: string, header: (name: string) => string | null): Promise<WebhookOutcome & { retry?: boolean }> {
  const cfg = paymentConfig().zazapay.config;
  if (!cfg) return { ok: false, reason: "not configured" };
  if (!verifyZazapaySignature(cfg.webhookSecret, rawBody, header)) return { ok: false, reason: "invalid signature" };

  const event = (safeJson(rawBody) ?? {}) as { event?: unknown; data?: unknown };
  const data = (typeof event.data === "object" && event.data !== null ? event.data : {}) as Record<string, unknown>;
  const text = (name: string): string | null => (typeof data[name] === "string" ? (data[name] as string) : null);
  const type = typeof event.event === "string" ? event.event : "";
  const payout = type === "tenant.payout.completed" || type === "tenant.payout.failed";
  // ZazaPay says to tell repeats apart by event and id. The amount is added because each part payment is news.
  const eventId = `${type}:${text("id") ?? createHash("sha256").update(rawBody).digest("hex")}:${text("received_amount") ?? ""}`.slice(0, 190);
  const kept = { event: type, id: text("id"), reference: text("payment_reference") ?? text("reference"), status: text("status"), received: text("received_amount") };

  const fresh = await recordWebhook("ZAZAPAY", eventId, true, kept);
  if (!fresh) {
    const seen = await prisma.paymentWebhookEvent.findUnique({ where: { provider_eventId: { provider: "ZAZAPAY", eventId } } });
    if (seen?.processedAt && seen.outcome !== "STATUS_FAILED") return { ok: true, duplicate: true };
  }
  // Any payment event is worth a look, because the payment is read back either way.
  if (!payout && !type.startsWith("tenant.payment.")) {
    await finish(eventId, "ZAZAPAY", "IGNORED");
    return { ok: true, reason: "event type not used" };
  }
  const attempt = await attemptForCallback("ZAZAPAY", payout ? text("payment_id") : text("id"), kept.reference);
  const deposit = attempt ? null : await depositForCallback(payout ? text("payment_id") : text("id"), kept.reference);
  if (deposit) {
    if (payout) {
      await noteOnDeposit(deposit, { payout: text("status"), net: text("net"), fee: text("fee"), transferFee: text("transfer_fee"), txHash: text("tx_hash") });
      if (type === "tenant.payout.failed") console.warn(JSON.stringify({ event: "payments.zazapay_payout_failed", depositId: deposit.id }));
      await finish(eventId, "ZAZAPAY", type === "tenant.payout.failed" ? "PAYOUT_FAILED" : "PAYOUT_COMPLETED");
      return { ok: true, applied: true };
    }
    try {
      const { status } = await syncDeposit(deposit.id, "PROVIDER");
      await finish(eventId, "ZAZAPAY", `DEPOSIT_${status}`);
      return { ok: true, applied: true };
    } catch {
      await finish(eventId, "ZAZAPAY", "STATUS_FAILED");
      return { ok: true, retry: true, reason: "could not verify with provider" };
    }
  }
  if (!attempt) {
    await finish(eventId, "ZAZAPAY", "NO_ATTEMPT");
    return { ok: true, reason: "no matching attempt" };
  }
  if (payout) {
    await noteOnAttempt(attempt.id, { transactionId: attempt.providerReference, payout: text("status"), net: text("net"), fee: text("fee"), transferFee: text("transfer_fee"), txHash: text("tx_hash") });
    if (type === "tenant.payout.failed") console.warn(JSON.stringify({ event: "payments.zazapay_payout_failed", attemptId: attempt.id }));
    await finish(eventId, "ZAZAPAY", type === "tenant.payout.failed" ? "PAYOUT_FAILED" : "PAYOUT_COMPLETED");
    return { ok: true, applied: true };
  }
  try {
    const { status } = await syncAttempt({ id: attempt.id, provider: attempt.provider, providerReference: attempt.providerReference ?? attempt.internalReference });
    if (type === "tenant.payment.overpaid") await noteOnAttempt(attempt.id, { transactionId: attempt.providerReference, overpaid: true, received: text("received_amount") });
    await finish(eventId, "ZAZAPAY", status);
    return { ok: true, applied: true };
  } catch {
    await finish(eventId, "ZAZAPAY", "STATUS_FAILED");
    return { ok: true, retry: true, reason: "could not verify with provider" };
  }
}

/** Telecel aggregator callback: HMAC-signed over the raw body. */
export async function handleTelecelCallback(rawBody: string, signature: string | null): Promise<WebhookOutcome> {
  const cfg = paymentConfig();
  const secret = cfg.telecel.config?.webhookSecret ?? null;
  const eventId = createHash("sha256").update(rawBody).digest("hex");

  const valid = Boolean(secret && signature && safeEqual(hmacHex(secret, rawBody), signature));
  const fresh = await recordWebhook("TELECEL_CASH", eventId, valid, safeJson(rawBody));
  if (!fresh) return { ok: true, duplicate: true };
  if (!valid) {
    await finish(eventId, "TELECEL_CASH", "BAD_SIGNATURE");
    return { ok: false, reason: "invalid signature" };
  }

  const payload = (safeJson(rawBody) ?? {}) as Record<string, unknown>;
  const ref = typeof payload["reference"] === "string" ? (payload["reference"] as string) : null;
  const providerId = typeof payload["id"] === "string" ? (payload["id"] as string) : null;
  const attempt = await attemptForCallback("TELECEL_CASH", providerId, ref);
  if (!attempt) {
    await finish(eventId, "TELECEL_CASH", "NO_ATTEMPT");
    return { ok: true, reason: "no matching attempt" };
  }
  if (!healthFor("TELECEL_CASH").available) {
    await finish(eventId, "TELECEL_CASH", "PROVIDER_UNAVAILABLE");
    return { ok: true, reason: "provider unavailable" };
  }
  const client = clientFor("TELECEL_CASH");
  const reference = attempt.providerReference ?? providerId;
  if (!client || !reference) {
    await finish(eventId, "TELECEL_CASH", "NO_REFERENCE");
    return { ok: true, reason: "no reference to verify" };
  }
  try {
    const result = await client.status(reference);
    await applyProviderResult(attempt.id, result, "PROVIDER");
    await finish(eventId, "TELECEL_CASH", result.status);
    return { ok: true, applied: true };
  } catch {
    await finish(eventId, "TELECEL_CASH", "STATUS_FAILED");
    return { ok: true, reason: "could not verify with provider" };
  }
}

const hmacHex = (secret: string, body: string): string => createHmac("sha256", secret).update(body).digest("hex");

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function safeJson(text: string, parse: (text: string) => unknown = JSON.parse): unknown {
  try {
    return parse(text);
  } catch {
    return null;
  }
}
