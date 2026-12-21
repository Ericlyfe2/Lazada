/** The admin Customer Support Centre. Every route needs `support:manage`, re-read from the database on each request. */
import express, { Router } from "express";
import { z } from "zod";
import {
  ATTACHMENT_MAX_BYTES, savedReplySchema, supportInboxQuerySchema, supportLinkSchema, supportMessageSchema, supportSettingsSchema, supportUpdateSchema,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { emailConfig, processDeliveries, pushConfig } from "../notifications/service.js";
import { checkUpload, sendAttachment } from "./attachments.js";
import { customerContext, escalate, getThread, inbox, markRead, postMessage, setTyping, staffUpdate, stats, supportAgents, ticketFor } from "./service.js";
import { availability, getSettings, markStaffSeen, saveSettings } from "./settings.js";
import { voiceConfig } from "./voice.js";
import { maybeRunInBackground } from "../communications/runner.js";
import { retryWhatsApp, whatsappConfig } from "./whatsapp.js";

export const supportAdminRouter = Router();
const manage = requirePermission("support:manage");
const staff = (userId: string) => ({ kind: "staff" as const, userId });

supportAdminRouter.get("/support/overview", manage, async (req, res) => {
  const me = requireUser(req);
  await markStaffSeen(me);
  await escalate();
  maybeRunInBackground();
  const [s, avail] = await Promise.all([stats(), availability()]);
  res.json({ stats: s, availability: avail });
});

supportAdminRouter.get("/support/conversations", manage, async (req, res) => {
  const me = requireUser(req);
  await markStaffSeen(me);
  res.json(await inbox(me, parse(supportInboxQuerySchema, req.query)));
});

supportAdminRouter.get("/support/conversations/:id", manage, async (req, res) => {
  const me = requireUser(req);
  await markStaffSeen(me);
  const after = typeof req.query["after"] === "string" ? req.query["after"] : undefined;
  res.json(await getThread(staff(me), param(req, "id"), after));
});

supportAdminRouter.get("/support/conversations/:id/context", manage, async (req, res) => {
  await ticketFor(staff(requireUser(req)), param(req, "id"));
  res.json(await customerContext(param(req, "id")));
});

supportAdminRouter.post("/support/conversations/:id/messages", manage, async (req, res) => {
  const b = parse(supportMessageSchema, req.body);
  const out = await postMessage(staff(requireUser(req)), param(req, "id"), { body: b.body, clientId: b.clientId });
  res.status(out.replayed ? 200 : 201).json(out.message);
});

supportAdminRouter.post("/support/conversations/:id/notes", manage, async (req, res) => {
  const b = parse(supportMessageSchema, req.body);
  const out = await postMessage(staff(requireUser(req)), param(req, "id"), { body: b.body, clientId: b.clientId, kind: "NOTE" });
  res.status(out.replayed ? 200 : 201).json(out.message);
});

supportAdminRouter.post("/support/conversations/:id/attachments", manage, express.raw({ type: "application/octet-stream", limit: ATTACHMENT_MAX_BYTES + 1024 }), async (req, res) => {
  const q = parse(z.object({ name: z.string().max(200).optional(), clientId: z.string().uuid(), caption: z.string().trim().max(500).optional() }), req.query);
  const file = checkUpload(req.body, q.name);
  const ticket = await ticketFor(staff(requireUser(req)), param(req, "id"));
  if (ticket.channel === "WHATSAPP") throw new AppError(409, "WHATSAPP_FILES", "Files cannot be sent to WhatsApp from here. Send them from the WhatsApp app.");
  const out = await postMessage(staff(requireUser(req)), param(req, "id"), { body: q.caption || `Sent a file: ${file.name}`, clientId: q.clientId, attachment: file });
  res.status(out.replayed ? 200 : 201).json(out.message);
});

supportAdminRouter.get("/support/conversations/:id/attachments/:attachmentId", manage, async (req, res) => {
  const t = await ticketFor(staff(requireUser(req)), param(req, "id"));
  await sendAttachment(res, t.id, param(req, "attachmentId"));
});

supportAdminRouter.post("/support/conversations/:id/messages/:messageId/retry", manage, async (req, res) => {
  await ticketFor(staff(requireUser(req)), param(req, "id"));
  const m = await retryWhatsApp(param(req, "id"), param(req, "messageId")).catch(() => {
    throw new AppError(404, "MESSAGE_NOT_FOUND", "Only a failed WhatsApp reply can be sent again");
  });
  res.json({ id: m.id, externalStatus: m.externalStatus, error: m.externalError });
});

supportAdminRouter.post("/support/conversations/:id/read", manage, async (req, res) => {
  await markRead(staff(requireUser(req)), param(req, "id"));
  res.status(204).end();
});

supportAdminRouter.post("/support/conversations/:id/typing", manage, async (req, res) => {
  await setTyping(staff(requireUser(req)), param(req, "id"));
  res.status(204).end();
});

supportAdminRouter.patch("/support/conversations/:id", manage, async (req, res) => {
  const b = parse(supportUpdateSchema, req.body);
  await staffUpdate(requireUser(req), param(req, "id"), b);
  res.json(await getThread(staff(requireUser(req)), param(req, "id")));
});

/**
 * Joins a WhatsApp conversation to an account. The agent must have checked who they are talking to; the server only
 * allows it when the account's own sign-in number is the WhatsApp number.
 */
supportAdminRouter.post("/support/conversations/:id/link", manage, async (req, res) => {
  const { userId } = parse(supportLinkSchema, req.body);
  const t = await ticketFor(staff(requireUser(req)), param(req, "id"));
  if (t.channel !== "WHATSAPP" || !t.waId) throw new AppError(409, "NOT_WHATSAPP", "Only WhatsApp conversations are linked this way");
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { phoneKey: true, phone: true } });
  if (!u) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  const digits = (u.phoneKey ?? u.phone ?? "").replace(/\D/g, "");
  if (digits !== t.waId) throw new AppError(409, "PHONE_MISMATCH", "That account's phone number is not this WhatsApp number");
  await prisma.$transaction([
    prisma.supportTicket.update({ where: { id: t.id }, data: { userId } }),
    prisma.supportEvent.create({ data: { ticketId: t.id, actorId: requireUser(req), type: "LINKED", data: { userId } } }),
  ]);
  res.json(await getThread(staff(requireUser(req)), t.id));
});

supportAdminRouter.get("/support/agents", manage, async (_req, res) => {
  const agents = await supportAgents();
  const load = await prisma.supportTicket.groupBy({ by: ["assigneeId"], where: { status: { notIn: ["RESOLVED", "CLOSED"] }, assigneeId: { in: agents.map((a) => a.id) } }, _count: { _all: true } });
  const seen = await prisma.user.findMany({ where: { id: { in: agents.map((a) => a.id) } }, select: { id: true, supportSeenAt: true } });
  res.json({
    items: agents.map((a) => ({
      id: a.id, name: [a.firstName, a.lastName].filter(Boolean).join(" ") || a.email, email: a.email,
      open: load.find((l) => l.assigneeId === a.id)?._count._all ?? 0,
      lastSeen: seen.find((s) => s.id === a.id)?.supportSeenAt?.toISOString() ?? null,
    })),
  });
});

supportAdminRouter.get("/support/settings", manage, async (_req, res) => res.json(await getSettings()));
supportAdminRouter.put("/support/settings", manage, async (req, res) => res.json(await saveSettings(parse(supportSettingsSchema, req.body), requireUser(req))));

supportAdminRouter.get("/support/replies", manage, async (_req, res) => {
  res.json({ items: await prisma.supportSavedReply.findMany({ orderBy: { title: "asc" }, select: { id: true, title: true, body: true } }) });
});
supportAdminRouter.post("/support/replies", manage, async (req, res) => {
  const b = parse(savedReplySchema, req.body);
  if ((await prisma.supportSavedReply.count()) >= 100) throw new AppError(409, "TOO_MANY", "Keep it to 100 saved replies");
  res.status(201).json(await prisma.supportSavedReply.create({ data: { ...b, createdBy: requireUser(req) }, select: { id: true, title: true, body: true } }));
});
supportAdminRouter.delete("/support/replies/:id", manage, async (req, res) => {
  await prisma.supportSavedReply.deleteMany({ where: { id: param(req, "id") } });
  res.status(204).end();
});

/** Which channels are really connected, with the webhook addresses to register. Names of missing settings, never values. */
supportAdminRouter.get("/support/channels", manage, async (_req, res) => {
  const origin = (process.env["APP_ORIGIN"] ?? "").replace(/\/$/, "");
  const wa = whatsappConfig();
  const [deliveries, calls] = await Promise.all([
    prisma.notificationDelivery.groupBy({ by: ["channel", "status"], where: { createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }, _count: { _all: true } }),
    prisma.supportCall.findMany({ orderBy: { createdAt: "desc" }, take: 10, select: { callSid: true, status: true, durationSec: true, createdAt: true } }),
  ]);
  const missing = (names: string[]) => names.filter((n) => !process.env[n]?.trim());
  res.json({
    whatsapp: { connected: wa !== null, template: wa?.templateName ?? null, webhook: origin ? `${origin}/api/v1/support/webhooks/whatsapp` : null, missing: missing(["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"]) },
    voice: { connected: voiceConfig() !== null, twiml: origin ? `${origin}/api/v1/support/voice/twiml` : null, missing: missing(["TWILIO_ACCOUNT_SID", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "TWILIO_TWIML_APP_SID", "TWILIO_AUTH_TOKEN", "TWILIO_CALLER_ID", "APP_ORIGIN"]) },
    push: { connected: pushConfig() !== null, missing: missing(["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) },
    email: { connected: emailConfig() !== null, missing: missing(["RESEND_API_KEY", "EMAIL_FROM"]) },
    deliveries: deliveries.map((d) => ({ channel: d.channel, status: d.status, count: d._count._all })),
    calls: calls.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
  });
});

/** The latest notification tries, so a failure can be looked into. Contents are not shown, only who and what happened. */
supportAdminRouter.get("/support/deliveries", manage, async (_req, res) => {
  const rows = await prisma.notificationDelivery.findMany({
    orderBy: { updatedAt: "desc" }, take: 50,
    include: { notification: { select: { title: true, user: { select: { email: true } } } } },
  });
  res.json({ items: rows.map((r) => ({ id: r.id, channel: r.channel, status: r.status, attempts: r.attempts, error: r.lastError, to: r.notification.user.email, title: r.notification.title, at: r.updatedAt.toISOString() })) });
});

supportAdminRouter.post("/support/deliveries/run", manage, async (_req, res) => res.json(await processDeliveries({ limit: 100 })));
