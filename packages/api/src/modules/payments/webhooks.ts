import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { PaymentProvider } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { paymentConfig } from "./config.js";
import { clientFor, healthFor } from "./registry.js";
import { applyProviderResult, attemptForCallback } from "./service.js";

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

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
