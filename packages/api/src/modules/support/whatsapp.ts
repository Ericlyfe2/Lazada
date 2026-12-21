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

type Sent = { ok: true; id: string } | { ok: false; error: string };

async function callGraph(body: object): Promise<Sent> {
  const cfg = whatsappConfig()!;
  try {
    const res = await fetch(`${cfg.baseUrl}/${cfg.version}/${cfg.phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { message?: string; code?: number } } | null;
    const id = data?.messages?.[0]?.id;
    if (res.ok && id) return { ok: true, id };
    return { ok: false, error: data?.error?.message ? `WhatsApp: ${data.error.message}` : `WhatsApp answered HTTP ${res.status}` };
  } catch {
    return { ok: false, error: "WhatsApp could not be reached" };
  }
}

/**
 * Sends a staff reply that is already saved. Inside the 24-hour window it goes as written; outside it, only the approved
 * template may be sent, and the message says so. The result is written on the message either way.
 */
export async function sendWhatsAppReply(t: SupportTicket, m: SupportMessage): Promise<SupportMessage> {
  const cfg = whatsappConfig();
  if (!cfg || !t.waId) return prisma.supportMessage.update({ where: { id: m.id }, data: { externalStatus: "failed", externalError: "WhatsApp is not connected" } });
  const open = t.lastInboundAt && Date.now() - t.lastInboundAt.getTime() < 24 * 3_600_000;
  const sent = open
    ? await callGraph({ to: t.waId, type: "text", text: { body: m.body, preview_url: false } })
    : await callGraph({ to: t.waId, type: "template", template: { name: cfg.templateName, language: { code: cfg.templateLanguage } } });
  return prisma.supportMessage.update({
    where: { id: m.id },
    data: sent.ok
      ? { externalId: sent.id, externalStatus: "sent", externalError: open ? null : "Outside WhatsApp's 24-hour window: the approved template was sent instead of this text." }
      : { externalStatus: "failed", externalError: sent.error },
  });
}

/** Sends a saved reply again after a failure. */
export async function retryWhatsApp(ticketId: string, messageId: string): Promise<SupportMessage> {
  const t = await prisma.supportTicket.findUniqueOrThrow({ where: { id: ticketId } });
  const m = await prisma.supportMessage.findFirstOrThrow({ where: { id: messageId, ticketId, fromStaff: true, externalStatus: "failed" } });
  return sendWhatsAppReply(t, m);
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
