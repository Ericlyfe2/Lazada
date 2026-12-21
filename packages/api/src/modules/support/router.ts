/** Customer and guest support routes, plus the WhatsApp and voice webhooks. */
import express, { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  ATTACHMENT_MAX_BYTES, SUPPORT_PHONE_DISPLAY, SUPPORT_TEL_URL, SUPPORT_WHATSAPP_URL,
  supportMessageSchema, supportRatingSchema, supportRecoverSchema, supportStartSchema, type SupportConfigDto,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { activePush, activeVoice } from "../communications/channels.js";
import { checkUpload, sendAttachment } from "./attachments.js";
import { customerAction, getThread, hashCode, listForCustomer, markRead, postMessage, rate, setTyping, startConversation, ticketFor, type Viewer } from "./service.js";
import { availability } from "./settings.js";
import { dialTwiml, MAX_CALLS_PER_DAY, unavailableTwiml, validTwilioRequest, voiceConfig, voiceToken } from "./voice.js";
import { handleWebhook, verifySignature, whatsappConfig } from "./whatsapp.js";

export const supportRouter = Router();

const GUEST_COOKIE = "lz_support";
const GUEST_COOKIE_DAYS = 180;

function setGuestCookie(res: Response, ticketId: string, code: string) {
  res.cookie(GUEST_COOKIE, `${ticketId}.${code}`, {
    signed: true, httpOnly: true, sameSite: "lax", secure: process.env["NODE_ENV"] === "production",
    maxAge: GUEST_COOKIE_DAYS * 86_400_000, path: "/api/v1/support",
  });
}

/** Who is asking: the signed-in account, and/or the one guest conversation their cookie's code opens. */
async function viewerOf(req: Request): Promise<Viewer & { kind: "customer" }> {
  const raw = (req.signedCookies as Record<string, unknown> | undefined)?.[GUEST_COOKIE];
  let guestTicketId: string | null = null;
  if (typeof raw === "string") {
    const [id, code] = raw.split(".");
    if (id && code && z.string().uuid().safeParse(id).success) {
      const t = await prisma.supportTicket.findUnique({ where: { id }, select: { guestTokenHash: true } });
      if (t?.guestTokenHash && t.guestTokenHash === hashCode(id, code)) guestTicketId = id;
    }
  }
  return { kind: "customer", userId: req.userId ?? null, guestTicketId };
}

/** What every support screen needs to draw itself: the one number, availability, and which extras are set up. */
supportRouter.get("/support/config", async (_req, res) => {
  const [cfg, voice] = await Promise.all([activePush(), activeVoice()]);
  const body: SupportConfigDto = {
    phoneDisplay: SUPPORT_PHONE_DISPLAY, telUrl: SUPPORT_TEL_URL, whatsappUrl: SUPPORT_WHATSAPP_URL,
    availability: await availability(), voice: voice !== null,
    push: { configured: cfg !== null, publicKey: cfg?.publicKey ?? null },
  };
  res.json(body);
});

supportRouter.get("/support/conversations", rateLimit(240, 60_000), async (req, res) => {
  res.json({ items: await listForCustomer(await viewerOf(req)) });
});

supportRouter.post("/support/conversations", rateLimit(8, 60_000), async (req, res) => {
  const b = parse(supportStartSchema, req.body);
  const userId = req.userId ?? null;
  const out = await startConversation(userId, userId ? { ...b, guest: undefined } : b);
  if (out.recoveryCode) setGuestCookie(res, out.ticketId, out.recoveryCode);
  res.status(201).json(out.thread);
});

/** A guest who lost their cookie (another browser, cleared data) opens their conversation with its reference and code. */
supportRouter.post("/support/recover", rateLimit(10, 60_000), async (req, res) => {
  const b = parse(supportRecoverSchema, req.body);
  const t = await prisma.supportTicket.findUnique({ where: { reference: b.reference }, select: { id: true, guestTokenHash: true } });
  if (!t?.guestTokenHash || t.guestTokenHash !== hashCode(t.id, b.code)) throw new AppError(404, "CONVERSATION_NOT_FOUND", "No conversation matches that reference and code");
  setGuestCookie(res, t.id, b.code);
  res.json(await getThread({ kind: "customer", userId: req.userId ?? null, guestTicketId: t.id }, t.id));
});

supportRouter.get("/support/conversations/:id", rateLimit(240, 60_000), async (req, res) => {
  const after = typeof req.query["after"] === "string" ? req.query["after"] : undefined;
  res.json(await getThread(await viewerOf(req), param(req, "id"), after));
});

supportRouter.post("/support/conversations/:id/messages", rateLimit(30, 60_000), async (req, res) => {
  const b = parse(supportMessageSchema, req.body);
  const out = await postMessage(await viewerOf(req), param(req, "id"), { body: b.body, clientId: b.clientId });
  res.status(out.replayed ? 200 : 201).json(out.message);
});

supportRouter.post("/support/conversations/:id/attachments", rateLimit(10, 60_000), express.raw({ type: "application/octet-stream", limit: ATTACHMENT_MAX_BYTES + 1024 }), async (req, res) => {
  const q = parse(z.object({ name: z.string().max(200).optional(), clientId: z.string().uuid(), caption: z.string().trim().max(500).optional() }), req.query);
  const file = checkUpload(req.body, q.name);
  const out = await postMessage(await viewerOf(req), param(req, "id"), { body: q.caption || `Sent a file: ${file.name}`, clientId: q.clientId, attachment: file });
  res.status(out.replayed ? 200 : 201).json(out.message);
});

supportRouter.get("/support/conversations/:id/attachments/:attachmentId", async (req, res) => {
  const t = await ticketFor(await viewerOf(req), param(req, "id"));
  await sendAttachment(res, t.id, param(req, "attachmentId"));
});

supportRouter.post("/support/conversations/:id/read", rateLimit(240, 60_000), async (req, res) => {
  await markRead(await viewerOf(req), param(req, "id"));
  res.status(204).end();
});

supportRouter.post("/support/conversations/:id/typing", rateLimit(60, 60_000), async (req, res) => {
  await setTyping(await viewerOf(req), param(req, "id"));
  res.status(204).end();
});

supportRouter.post("/support/conversations/:id/close", rateLimit(20, 60_000), async (req, res) => {
  await customerAction(await viewerOf(req), param(req, "id"), "close");
  res.json(await getThread(await viewerOf(req), param(req, "id")));
});

supportRouter.post("/support/conversations/:id/reopen", rateLimit(20, 60_000), async (req, res) => {
  await customerAction(await viewerOf(req), param(req, "id"), "reopen");
  res.json(await getThread(await viewerOf(req), param(req, "id")));
});

supportRouter.post("/support/conversations/:id/rating", rateLimit(20, 60_000), async (req, res) => {
  const b = parse(supportRatingSchema, req.body);
  await rate(await viewerOf(req), param(req, "id"), b.rating, b.comment);
  res.status(204).end();
});

// ---- WhatsApp Cloud API webhook

supportRouter.get("/support/webhooks/whatsapp", (req, res) => {
  const cfg = whatsappConfig();
  const ok = cfg && req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === cfg.verifyToken && typeof req.query["hub.challenge"] === "string";
  if (!ok) throw new AppError(403, "WEBHOOK_VERIFY_FAILED", "Verification failed");
  res.type("text/plain").send(req.query["hub.challenge"]);
});

supportRouter.post("/support/webhooks/whatsapp", rateLimit(600, 60_000), async (req, res) => {
  const cfg = whatsappConfig();
  if (!cfg) throw new AppError(503, "WHATSAPP_NOT_CONFIGURED", "WhatsApp is not connected");
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!verifySignature(raw, req.header("x-hub-signature-256"), cfg.appSecret)) throw new AppError(401, "BAD_SIGNATURE", "Signature does not match");
  res.json(await handleWebhook(req.body));
});

// ---- Voice (Twilio)

supportRouter.post("/support/voice/token", rateLimit(10, 60_000), async (req, res) => {
  const userId = requireUser(req);
  if (!(await activeVoice())) throw new AppError(409, "VOICE_NOT_CONFIGURED", `Calling from the website is not available right now. Call ${SUPPORT_PHONE_DISPLAY} from your phone instead.`);
  // a cap per person per day, on top of the per-address rate limit, so the paid line cannot be run up
  const today = await prisma.supportCall.count({ where: { userId, createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
  if (today >= MAX_CALLS_PER_DAY) throw new AppError(429, "TOO_MANY_CALLS", `You have reached today's limit for website calls. Call ${SUPPORT_PHONE_DISPLAY} from your phone instead.`);
  res.json(await voiceToken(userId));
});

const twilioForm = express.urlencoded({ extended: false, limit: "20kb" });
function twilioParams(req: Request): Record<string, string> {
  return Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
}

supportRouter.post("/support/voice/twiml", twilioForm, async (req, res) => {
  const cfg = voiceConfig();
  const params = twilioParams(req);
  if (!cfg || !validTwilioRequest(req.header("x-twilio-signature"), `${cfg.origin}${req.originalUrl}`, params)) throw new AppError(401, "BAD_SIGNATURE", "Signature does not match");
  // switched off after the token was given out: tell the caller, place no call
  if (!(await activeVoice())) {
    res.type("text/xml").send(unavailableTwiml());
    return;
  }
  const userId = params["From"]?.startsWith("client:user-") ? params["From"].slice("client:user-".length) : null;
  if (params["CallSid"]) {
    await prisma.supportCall.upsert({ where: { callSid: params["CallSid"] }, create: { callSid: params["CallSid"], userId, status: "initiated" }, update: {} });
  }
  res.type("text/xml").send(dialTwiml(`${cfg.origin}/api/v1/support/voice/status`));
});

supportRouter.post("/support/voice/status", twilioForm, async (req, res) => {
  const cfg = voiceConfig();
  const params = twilioParams(req);
  if (!cfg || !validTwilioRequest(req.header("x-twilio-signature"), `${cfg.origin}${req.originalUrl}`, params)) throw new AppError(401, "BAD_SIGNATURE", "Signature does not match");
  const sid = params["ParentCallSid"] ?? params["CallSid"];
  if (sid) {
    const status = params["CallStatus"] ?? "unknown";
    const duration = params["CallDuration"] ? Number(params["CallDuration"]) : null;
    await prisma.supportCall.upsert({
      where: { callSid: sid },
      create: { callSid: sid, status, durationSec: duration },
      update: { status, ...(duration !== null ? { durationSec: duration } : {}) },
    });
  }
  res.type("text/xml").send("<Response/>");
});
