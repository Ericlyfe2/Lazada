/**
 * Calling support from the browser through Twilio Programmable Voice. The browser gets a short-lived token that can only
 * place calls through our TwiML app; the number dialled is fixed here, never taken from the request, so the feature
 * cannot be used to call anyone else. Twilio's own callbacks are trusted only with a valid X-Twilio-Signature.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { SignJWT } from "jose";
import { SUPPORT_PHONE_E164 } from "@lazaada/shared";

const text = (v: string | undefined): string | null => (v && v.trim() ? v.trim() : null);

export function voiceConfig() {
  const accountSid = text(process.env["TWILIO_ACCOUNT_SID"]);
  const apiKeySid = text(process.env["TWILIO_API_KEY_SID"]);
  const apiKeySecret = text(process.env["TWILIO_API_KEY_SECRET"]);
  const appSid = text(process.env["TWILIO_TWIML_APP_SID"]);
  const authToken = text(process.env["TWILIO_AUTH_TOKEN"]);
  const callerId = text(process.env["TWILIO_CALLER_ID"]);
  const origin = text(process.env["APP_ORIGIN"]);
  if (!accountSid || !apiKeySid || !apiKeySecret || !appSid || !authToken || !callerId || !origin) return null;
  return { accountSid, apiKeySid, apiKeySecret, appSid, authToken, callerId, origin: origin.replace(/\/$/, "") };
}

/** Website calls one person may start in 24 hours. */
export const MAX_CALLS_PER_DAY = Number(process.env["VOICE_MAX_CALLS_PER_DAY"] ?? 20) || 20;
/** The longest a website call may last; Twilio ends it then. */
export const MAX_CALL_SECONDS = Math.min(Number(process.env["VOICE_MAX_CALL_SECONDS"] ?? 1800) || 1800, 4 * 3600);
/** Token lifetime: long enough to place a call, short enough that a leaked token is soon useless. */
const TOKEN_TTL = 600;

/** A Twilio Access Token with one Voice grant: outgoing calls through our app only, no incoming calls. Ten minutes. */
export async function voiceToken(userId: string): Promise<{ token: string; identity: string; expiresIn: number }> {
  const cfg = voiceConfig()!;
  const now = Math.floor(Date.now() / 1000);
  const identity = `user-${userId}`;
  const token = await new SignJWT({ grants: { identity, voice: { outgoing: { application_sid: cfg.appSid }, incoming: { allow: false } } } })
    .setProtectedHeader({ alg: "HS256", typ: "JWT", cty: "twilio-fpa;v=1" })
    .setJti(`${cfg.apiKeySid}-${now}`)
    .setIssuer(cfg.apiKeySid)
    .setSubject(cfg.accountSid)
    .setIssuedAt(now)
    .setExpirationTime(now + TOKEN_TTL)
    .sign(new TextEncoder().encode(cfg.apiKeySecret));
  return { token, identity, expiresIn: TOKEN_TTL };
}

/** Twilio's request signature: HMAC-SHA1 over the full URL followed by each POST field name and value, sorted by name. */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha1", authToken).update(data).digest("base64");
}

export function validTwilioRequest(signature: string | undefined, url: string, params: Record<string, string>): boolean {
  const cfg = voiceConfig();
  if (!cfg || !signature) return false;
  const a = Buffer.from(twilioSignature(cfg.authToken, url, params));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

const xml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What Twilio does with the call: ring the support line for 30 seconds, end it after the time limit, report progress
 *  to us. No record attribute: calls are never recorded. */
export function dialTwiml(statusUrl: string): string {
  const cfg = voiceConfig()!;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial callerId="${xml(cfg.callerId)}" timeout="30" answerOnBridge="true" timeLimit="${MAX_CALL_SECONDS}"><Number statusCallback="${xml(statusUrl)}" statusCallbackEvent="initiated ringing answered completed">${SUPPORT_PHONE_E164}</Number></Dial></Response>`;
}

/** Said when website calling was switched off after the caller got a token. */
export function unavailableTwiml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Website calling is not available right now. Please call Lazaada support from your phone.</Say><Hangup/></Response>`;
}
