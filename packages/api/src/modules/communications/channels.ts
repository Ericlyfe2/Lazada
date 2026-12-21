/**
 * The on/off state of the four outside communication systems. A channel works only when its server settings exist AND
 * staff switched it on, and switching on is refused unless a check against the real provider succeeded in the last
 * few minutes. Nothing here reports a channel as working because its settings merely exist.
 */
import { createECDH } from "node:crypto";
import type { CommunicationChannel, Prisma } from "@prisma/client";
import { COMM_CHANNEL_LABELS, SUPPORT_PHONE_E164, type CommChannel, type CommChannelDto } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { pushConfig } from "../notifications/service.js";
import { voiceConfig } from "../support/voice.js";
import { whatsappConfig } from "../support/whatsapp.js";

/** How long a successful provider check allows switching a channel on. */
export const VERIFY_WINDOW_MS = 15 * 60_000;

const REQUIRED: Record<CommChannel, string[]> = {
  WHATSAPP: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"],
  VOICE: ["TWILIO_ACCOUNT_SID", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "TWILIO_TWIML_APP_SID", "TWILIO_AUTH_TOKEN", "TWILIO_CALLER_ID", "APP_ORIGIN"],
  PUSH: ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"],
  RETRIES: ["CRON_SECRET"],
};

const missing = (ch: CommChannel): string[] => REQUIRED[ch].filter((k) => !process.env[k]?.trim());
export const configured = (ch: CommChannel): boolean => missing(ch).length === 0;

async function state(ch: CommChannel) {
  return prisma.communicationChannelState.findUnique({ where: { channel: ch as CommunicationChannel } });
}

/** True only when the channel is set up and switched on. Every sending path asks this first. */
export async function isActive(ch: CommChannel): Promise<boolean> {
  if (!configured(ch)) return false;
  return (await state(ch))?.enabled === true;
}

export const activePush = async () => ((await isActive("PUSH")) ? pushConfig() : null);
export const activeVoice = async () => ((await isActive("VOICE")) ? voiceConfig() : null);
export const activeWhatsApp = async () => ((await isActive("WHATSAPP")) ? whatsappConfig() : null);

/** Records a provider success or failure on the channel, for the admin screen. */
export async function recordResult(ch: CommChannel, result: { ok: true } | { ok: false; error: string }): Promise<void> {
  const now = new Date();
  const data = result.ok ? { lastSuccessAt: now } : { lastError: result.error.slice(0, 300), lastErrorAt: now };
  await prisma.communicationChannelState.upsert({ where: { channel: ch }, create: { channel: ch, ...data }, update: data });
}

type Check = { ok: true; details: Record<string, string | number | boolean | null> } | { ok: false; error: string };

async function getJson(url: string, headers: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

/** Asks Meta for the configured phone number: proves the token works and the number belongs to it. */
async function checkWhatsApp(): Promise<Check> {
  const cfg = whatsappConfig();
  if (!cfg) return { ok: false, error: `Missing settings: ${missing("WHATSAPP").join(", ")}` };
  try {
    const auth = { authorization: `Bearer ${cfg.token}` };
    const r = await getJson(`${cfg.baseUrl}/${cfg.version}/${cfg.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`, auth);
    if (r.status !== 200 || !r.body?.["display_phone_number"]) {
      const err = (r.body?.["error"] as { message?: string } | undefined)?.message;
      return { ok: false, error: err ? `Meta: ${err}` : `Meta answered HTTP ${r.status}` };
    }
    const display = String(r.body["display_phone_number"]);
    const details: Record<string, string | number | boolean | null> = {
      phoneNumber: display,
      verifiedName: (r.body["verified_name"] as string | undefined) ?? null,
      qualityRating: (r.body["quality_rating"] as string | undefined) ?? null,
      matchesSupportNumber: display.replace(/\D/g, "") === SUPPORT_PHONE_E164.replace(/\D/g, ""),
    };
    const waba = process.env["WHATSAPP_BUSINESS_ACCOUNT_ID"]?.trim();
    if (waba) {
      const w = await getJson(`${cfg.baseUrl}/${cfg.version}/${waba}?fields=name`, auth);
      details["businessAccountId"] = waba;
      details["businessAccountName"] = w.status === 200 ? ((w.body?.["name"] as string | undefined) ?? null) : `not readable (HTTP ${w.status})`;
    }
    return { ok: true, details };
  } catch {
    return { ok: false, error: "Meta could not be reached" };
  }
}

/** Reads the Twilio account and the TwiML app with the API key the browser tokens are signed with. */
async function checkVoice(): Promise<Check> {
  const cfg = voiceConfig();
  if (!cfg) return { ok: false, error: `Missing settings: ${missing("VOICE").join(", ")}` };
  const base = (process.env["TWILIO_API_BASE_URL"]?.trim() || "https://api.twilio.com").replace(/\/$/, "");
  const auth = { authorization: `Basic ${Buffer.from(`${cfg.apiKeySid}:${cfg.apiKeySecret}`).toString("base64")}` };
  try {
    const acct = await getJson(`${base}/2010-04-01/Accounts/${cfg.accountSid}.json`, auth);
    if (acct.status !== 200) return { ok: false, error: `Twilio refused the account check (HTTP ${acct.status}): check TWILIO_ACCOUNT_SID and the API key` };
    const app = await getJson(`${base}/2010-04-01/Accounts/${cfg.accountSid}/Applications/${cfg.appSid}.json`, auth);
    if (app.status !== 200) return { ok: false, error: `Twilio has no TwiML app ${cfg.appSid} on this account (HTTP ${app.status})` };
    const expected = `${cfg.origin}/api/v1/support/voice/twiml`;
    const voiceUrl = (app.body?.["voice_url"] as string | undefined) ?? "";
    if (voiceUrl !== expected) return { ok: false, error: `The TwiML app's Voice URL must be ${expected} (it is ${voiceUrl || "empty"})` };
    return {
      ok: true,
      details: {
        accountName: (acct.body?.["friendly_name"] as string | undefined) ?? null,
        accountStatus: (acct.body?.["status"] as string | undefined) ?? null,
        callerId: cfg.callerId,
        dials: SUPPORT_PHONE_E164,
        twimlApp: (app.body?.["friendly_name"] as string | undefined) ?? cfg.appSid,
      },
    };
  } catch {
    return { ok: false, error: "Twilio could not be reached" };
  }
}

/**
 * Push has no account to ask, so the check proves the key pair: the public key must be the P-256 point that belongs
 * to the private key. A wrong pair would be refused by every browser's push service.
 */
function checkPush(): Check {
  const cfg = pushConfig();
  if (!cfg) return { ok: false, error: `Missing settings: ${missing("PUSH").join(", ")}` };
  try {
    const priv = Buffer.from(cfg.privateKey, "base64url");
    const pub = Buffer.from(cfg.publicKey, "base64url");
    if (priv.length !== 32 || pub.length !== 65) return { ok: false, error: "VAPID keys have the wrong length (expected 32-byte private, 65-byte public)" };
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(priv);
    if (!ecdh.getPublicKey().equals(pub)) return { ok: false, error: "VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY" };
    if (!/^(mailto:|https:\/\/)/.test(cfg.subject)) return { ok: false, error: "VAPID_SUBJECT must start with mailto: or https://" };
    return { ok: true, details: { subject: cfg.subject, publicKeyStart: `${cfg.publicKey.slice(0, 12)}…` } };
  } catch {
    return { ok: false, error: "VAPID keys could not be read" };
  }
}

function checkRetries(): Check {
  if (!configured("RETRIES")) return { ok: false, error: "Missing setting: CRON_SECRET (the scheduled runs refuse to start without it)" };
  return { ok: true, details: { schedule: "Vercel daily cron, GitHub Actions every 5 minutes, and while staff have the support inbox open" } };
}

/** Runs the provider check and stores its outcome. */
export async function verifyChannel(ch: CommChannel, actorId: string): Promise<{ ok: boolean; error: string | null }> {
  const r = ch === "WHATSAPP" ? await checkWhatsApp() : ch === "VOICE" ? await checkVoice() : ch === "PUSH" ? checkPush() : checkRetries();
  const now = new Date();
  const data = r.ok
    ? { verifiedAt: now, lastSuccessAt: now, details: r.details as Prisma.InputJsonObject, updatedBy: actorId }
    : { verifiedAt: null, enabled: false, lastError: r.error.slice(0, 300), lastErrorAt: now, updatedBy: actorId };
  await prisma.communicationChannelState.upsert({ where: { channel: ch }, create: { channel: ch, ...data }, update: data });
  return { ok: r.ok, error: r.ok ? null : r.error };
}

/** Switching off is always allowed; switching on needs the settings and a fresh successful check. */
export async function setEnabled(ch: CommChannel, enabled: boolean, actorId: string): Promise<void> {
  if (enabled) {
    if (!configured(ch)) throw new AppError(409, "CHANNEL_NOT_CONFIGURED", `${COMM_CHANNEL_LABELS[ch]} is missing settings: ${missing(ch).join(", ")}`);
    const s = await state(ch);
    if (!s?.verifiedAt || Date.now() - s.verifiedAt.getTime() > VERIFY_WINDOW_MS) {
      throw new AppError(409, "CHANNEL_NOT_VERIFIED", `Run the check for ${COMM_CHANNEL_LABELS[ch]} first; it can be switched on within 15 minutes of a successful check`);
    }
  }
  await prisma.communicationChannelState.upsert({ where: { channel: ch }, create: { channel: ch, enabled, updatedBy: actorId }, update: { enabled, updatedBy: actorId } });
}

export async function channelDto(ch: CommChannel, stats: Record<string, number>): Promise<CommChannelDto> {
  const s = await state(ch);
  const ok = configured(ch);
  return {
    channel: ch, label: COMM_CHANNEL_LABELS[ch], configured: ok, missing: missing(ch),
    enabled: ok && s?.enabled === true,
    canEnable: ok && !!s?.verifiedAt && Date.now() - s.verifiedAt.getTime() <= VERIFY_WINDOW_MS,
    verifiedAt: s?.verifiedAt?.toISOString() ?? null,
    lastSuccessAt: s?.lastSuccessAt?.toISOString() ?? null,
    lastError: s?.lastError ?? null,
    lastErrorAt: s?.lastErrorAt?.toISOString() ?? null,
    details: (s?.details as Record<string, string | number | boolean | null> | null) ?? {},
    stats,
  };
}
