/**
 * WhatsApp Business Platform (Cloud API). Without the five settings below nothing here runs: the shop still offers the
 * wa.me link, which opens the customer's own WhatsApp but never brings messages into this system.
 * Webhooks are trusted only with a valid X-Hub-Signature-256 over the exact body, and each event is processed once.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Prisma, type SupportMessage, type SupportTicket } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { notify } from "../notifications/service.js";

const text = (v: string | undefined): string | null => (v && v.trim() ? v.trim() : null);

export function whatsappConfig() {
  const token = text(process.env["WHATSAPP_ACCESS_TOKEN"]);
  const phoneNumberId = text(process.env["WHATSAPP_PHONE_NUMBER_ID"]);
  const appSecret = text(process.env["WHATSAPP_APP_SECRET"]);
  const verifyToken = text(process.env["WHATSAPP_VERIFY_TOKEN"]);
  if (!token || !phoneNumberId || !appSecret || !verifyToken) return null;
  return {
    token, phoneNumberId, appSecret, verifyToken,
    baseUrl: (text(process.env["WHATSAPP_API_BASE_URL"]) ?? "https://graph.facebook.com").replace(/\/$/, ""),
    version: text(process.env["WHATSAPP_API_VERSION"]) ?? "v21.0",
    templateName: text(process.env["WHATSAPP_TEMPLATE_NAME"]),
    templateLanguage: text(process.env["WHATSAPP_TEMPLATE_LANGUAGE"]) ?? "en_US",
  };
}

export function verifySignature(raw: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!raw || !header?.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(raw).digest("hex"));
  const got = Buffer.from(header.slice(7));
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** `retry`: Meta clearly refused for a passing reason (busy, rate limit), so nothing was sent and trying again is safe. */
type Sent = { ok: true; id: string } | { ok: false; error: string; retry: boolean; retryAfterMs?: number };

// Meta error codes that mean "not now" rather than "never": rate limits and temporary outages.
const TRANSIENT_CODES = new Set([4, 17, 32, 80007, 130429, 131000, 131016, 131048, 131056, 133004]);

async function callGraph(body: object): Promise<Sent> {
  const cfg = whatsappConfig()!;
  let res: Response;
  try {
    res = await fetch(`${cfg.baseUrl}/${cfg.version}/${cfg.phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    // a time-out may mean Meta sent it and the answer was lost: never repeat it by itself, or the customer gets it twice
    if ((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError") return { ok: false, retry: false, error: "Meta did not answer in time; the message may or may not have been sent. Check WhatsApp before sending it again." };
    return { ok: false, retry: true, error: "WhatsApp could not be reached" };
  }
  const data = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } } | null;
  const id = data?.messages?.[0]?.id;
  if (res.ok && id) return { ok: true, id };
  const code = data?.error?.code;
  const retry = res.status === 429 || res.status >= 500 || (code !== undefined && TRANSIENT_CODES.has(code));
  const after = Number(res.headers.get("retry-after"));
  return {
    ok: false, retry,
    ...(Number.isFinite(after) && after > 0 ? { retryAfterMs: Math.min(after, 3600) * 1000 } : {}),
    error: data?.error?.message ? `WhatsApp: ${data.error.message}` : `WhatsApp answered HTTP ${res.status}`,
  };
}

const WINDOW_MS = 24 * 3_600_000;
const STALE_PROCESSING_MS = 5 * 60_000;

/** Copies an outbound row's state onto the support message it carries, so the conversation shows it. */
async function mirror(o: { supportMessageId: string | null; status: string; waMessageId: string | null; lastError: string | null }): Promise<void> {
  if (!o.supportMessageId) return;
  const externalStatus = o.status === "retrying" || o.status === "pending" || o.status === "processing" ? "pending" : o.status;
  await prisma.supportMessage.update({ where: { id: o.supportMessageId }, data: { externalStatus, externalError: o.lastError, ...(o.waMessageId ? { externalId: o.waMessageId } : {}) } });
}

/**
 * One try at one outbound message. The row is claimed first, so two workers never send it twice. Replies inside the
 * customer's 24-hour window go as written; outside it only the approved template may be sent.
 */
async function attempt(id: string): Promise<void> {
  const row = await prisma.whatsAppOutbound.findUnique({ where: { id } });
  if (!row) return;
  if (!["pending", "retrying"].includes(row.status)) return;
  // the claim: only one caller can move it from waiting to processing
  const claimed = await prisma.whatsAppOutbound.updateMany({ where: { id, status: row.status, attempts: row.attempts }, data: { status: "processing", attempts: { increment: 1 } } });
  if (claimed.count === 0) return;
  const attempts = row.attempts + 1;
  const done = async (data: { status: string; waMessageId?: string; lastError: string | null; nextAttemptAt?: Date }) => {
    const o = await prisma.whatsAppOutbound.update({ where: { id }, data });
    await mirror(o);
    const { recordResult } = await import("../communications/channels.js");
    if (data.status === "sent") await recordResult("WHATSAPP", { ok: true });
    else if (data.lastError) await recordResult("WHATSAPP", { ok: false, error: data.lastError });
  };
  const { activeWhatsApp } = await import("../communications/channels.js");
  const cfg = await activeWhatsApp();
  if (!cfg) return done({ status: "failed", lastError: "WhatsApp Business is not connected or is switched off" });
  let payload: object;
  let note: string | null = null;
  if (row.kind === "REPLY") {
    const t = row.ticketId ? await prisma.supportTicket.findUnique({ where: { id: row.ticketId } }) : null;
    if (!t) return done({ status: "failed", lastError: "The conversation no longer exists" });
    if (t.waOptedOut) return done({ status: "failed", lastError: "The customer opted out of WhatsApp messages" });
    const open = t.lastInboundAt && Date.now() - t.lastInboundAt.getTime() < WINDOW_MS;
    if (!open && !cfg.templateName) return done({ status: "failed", lastError: "Outside WhatsApp's 24-hour window and no approved template is set up" });
    payload = open
      ? { to: row.to, type: "text", text: { body: row.body, preview_url: false } }
      : { to: row.to, type: "template", template: { name: cfg.templateName, language: { code: cfg.templateLanguage } } };
    if (!open) note = "Outside WhatsApp's 24-hour window: the approved template was sent instead of this text.";
  } else {
    // a test (or any message we start) must be an approved template: Meta refuses free text to someone who has not written
    payload = { to: row.to, type: "template", template: { name: cfg.templateName ?? "hello_world", language: { code: cfg.templateName ? cfg.templateLanguage : "en_US" } } };
  }
  const sent = await callGraph(payload);
  if (sent.ok) return done({ status: "sent", waMessageId: sent.id, lastError: note });
  const { getSettings } = await import("./settings.js");
  const schedule = (await getSettings()).retryMinutes;
  if (sent.retry && attempts <= schedule.length) {
    const wait = Math.max(schedule[attempts - 1]! * 60_000, sent.retryAfterMs ?? 0);
    return done({ status: "retrying", lastError: sent.error, nextAttemptAt: new Date(Date.now() + wait) });
  }
  return done({ status: "failed", lastError: sent.error });
}

/** Sends a staff reply that is already saved, through the outbound queue. Returns the message with its new state. */
export async function sendWhatsAppReply(t: SupportTicket, m: SupportMessage): Promise<SupportMessage> {
  const o = await prisma.whatsAppOutbound.upsert({
    where: { supportMessageId: m.id },
    create: { to: t.waId ?? "", kind: "REPLY", supportMessageId: m.id, ticketId: t.id, body: m.body, createdBy: m.authorId },
    update: {},
  });
  await attempt(o.id);
  return prisma.supportMessage.findUniqueOrThrow({ where: { id: m.id } });
}

/** A test message to a number staff typed: the approved template (Meta's hello_world when none is set). */
export async function sendWhatsAppTest(to: string, actorId: string) {
  const o = await prisma.whatsAppOutbound.create({ data: { to: to.replace(/\D/g, ""), kind: "TEST", body: "Test message from Lazaada admin", createdBy: actorId } });
  await attempt(o.id);
  return prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id: o.id } });
}

/** Sends a failed reply again, by hand. */
export async function retryWhatsApp(ticketId: string, messageId: string): Promise<SupportMessage> {
  const t = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticketId } });
  const m = await prisma.supportMessage.findFirstOrThrow({ where: { id: messageId, ticketId, fromStaff: true, externalStatus: "failed" } });
  await prisma.whatsAppOutbound.updateMany({ where: { supportMessageId: m.id, status: "failed" }, data: { status: "retrying", nextAttemptAt: new Date() } });
  return sendWhatsAppReply(t, m);
}

/** Works the WhatsApp queue: due retries, and tries left half-done by a function that was stopped. */
export async function processWhatsAppQueue(limit = 50): Promise<{ sent: number; retrying: number; failed: number; unconfirmed: number }> {
  // a "processing" row left behind may already have been sent; it is marked for a person to check, never resent blindly
  const stuck = await prisma.whatsAppOutbound.findMany({ where: { status: "processing", updatedAt: { lt: new Date(Date.now() - STALE_PROCESSING_MS) } }, select: { id: true } });
  for (const { id } of stuck) {
    const done = await prisma.whatsAppOutbound.updateMany({
      where: { id, status: "processing" },
      data: { status: "failed", lastError: "Stopped while sending; it may or may not have been sent. Check WhatsApp before sending it again." },
    });
    if (done.count) await mirror(await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id } }));
  }
  const stale = { count: stuck.length };
  const due = await prisma.whatsAppOutbound.findMany({ where: { status: { in: ["pending", "retrying"] }, nextAttemptAt: { lte: new Date() } }, orderBy: { createdAt: "asc" }, take: limit, select: { id: true } });
  for (const d of due) await attempt(d.id);
  const after = await prisma.whatsAppOutbound.findMany({ where: { id: { in: due.map((d) => d.id) } }, select: { status: true } });
  return {
    sent: after.filter((r) => r.status === "sent").length,
    retrying: after.filter((r) => r.status === "retrying").length,
    failed: after.filter((r) => r.status === "failed").length,
    unconfirmed: stale.count,
  };
}

const RANK: Record<string, number> = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
const STOP = /^\s*(stop|unsubscribe|opt[\s-]?out|cancel)\s*$/i;
const START = /^\s*(start|unstop|subscribe)\s*$/i;

interface Inbound { from: string; id: string; timestamp?: string; type: string; text?: { body?: string } }
interface StatusUpdate { id: string; status: string; errors?: { title?: string; message?: string }[] }

/** Handles one verified webhook body. Returns what it did, for the response and the tests. */
export async function handleWebhook(payload: unknown): Promise<{ messages: number; statuses: number; duplicates: number }> {
  const out = { messages: 0, statuses: 0, duplicates: 0 };
  const entries = (payload as { entry?: { changes?: { value?: { messages?: Inbound[]; statuses?: StatusUpdate[]; contacts?: { wa_id?: string; profile?: { name?: string } }[] } }[] }[] })?.entry ?? [];
  for (const change of entries.flatMap((e) => e.changes ?? [])) {
    const v = change.value ?? {};
    for (const msg of v.messages ?? []) {
      if (!(await firstTime(msg.id, "message"))) { out.duplicates++; continue; }
      const name = v.contacts?.find((c) => c.wa_id === msg.from)?.profile?.name ?? null;
      await inbound(msg, name);
      out.messages++;
    }
    for (const s of v.statuses ?? []) {
      if (!(await firstTime(`${s.id}:${s.status}`, "status"))) { out.duplicates++; continue; }
      const o = await prisma.whatsAppOutbound.findUnique({ where: { waMessageId: s.id } });
      if (o && (RANK[s.status] ?? -1) > (RANK[o.status] ?? 0)) {
        await prisma.whatsAppOutbound.update({ where: { id: o.id }, data: { status: s.status, ...(s.status === "failed" ? { lastError: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? "WhatsApp could not deliver it" } : {}) } });
      }
      const m = await prisma.supportMessage.findUnique({ where: { externalId: s.id } });
      // statuses can arrive out of order; never step back from read to delivered
      if (m && (RANK[s.status] ?? -1) > (RANK[m.externalStatus ?? "pending"] ?? 0)) {
        await prisma.supportMessage.update({ where: { id: m.id }, data: { externalStatus: s.status, ...(s.status === "failed" ? { externalError: s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? "WhatsApp could not deliver it" } : {}) } });
      }
      out.statuses++;
    }
  }
  return out;
}

async function firstTime(id: string, kind: string): Promise<boolean> {
  try {
    await prisma.whatsAppEvent.create({ data: { id, kind } });
    return true;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false;
    throw e;
  }
}

async function inbound(msg: Inbound, name: string | null): Promise<void> {
  const waId = msg.from.replace(/\D/g, "");
  const at = msg.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date();
  const body = msg.type === "text" ? (msg.text?.body ?? "").slice(0, 4000) : `[${msg.type} received: open WhatsApp on the support phone to see it]`;
  let t = await prisma.supportTicket.findFirst({ where: { channel: "WHATSAPP", waId, status: { not: "CLOSED" } }, orderBy: { lastActivityAt: "desc" } });
  if (!t) {
    // a number is not proof of identity, so a new WhatsApp contact is never joined to an account by itself
    t = await prisma.supportTicket.create({ data: { channel: "WHATSAPP", waId, guestName: name, subject: `WhatsApp from +${waId}`, status: "WAITING_SUPPORT" } });
    await prisma.supportEvent.create({ data: { ticketId: t.id, type: "CREATED", data: { channel: "WHATSAPP" } } });
  }
  const optOut = msg.type === "text" && STOP.test(body);
  const optIn = msg.type === "text" && START.test(body);
  await prisma.supportMessage.create({ data: { ticketId: t.id, authorId: t.userId, body, externalId: msg.id, externalStatus: "received", createdAt: at } });
  await prisma.supportTicket.update({
    where: { id: t.id },
    data: {
      lastInboundAt: at, lastActivityAt: new Date(), status: "WAITING_SUPPORT", resolvedAt: null,
      ...(name && !t.guestName ? { guestName: name } : {}),
      ...(optOut ? { waOptedOut: true } : optIn ? { waOptedOut: false } : {}),
    },
  });
  if (optOut || optIn) {
    await prisma.supportMessage.create({ data: { ticketId: t.id, kind: "SYSTEM", body: optOut ? "The customer opted out of WhatsApp messages. No replies can be sent until they send START." : "The customer opted back in to WhatsApp messages." } });
  }
  const { supportAgents } = await import("./service.js");
  const recipients = t.assigneeId ? [t.assigneeId] : (await supportAgents()).map((a) => a.id);
  await notify(recipients, { kind: "SUPPORT_MESSAGE", title: `WhatsApp: ${name ?? `+${waId}`} (${t.reference})`, body, sender: name ?? `+${waId}`, link: `/admin/support?c=${t.id}`, ticketId: t.id });
}
