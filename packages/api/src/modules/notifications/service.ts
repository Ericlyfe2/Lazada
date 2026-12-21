/**
 * Notifications: one in-app record per person, plus a try per outside channel (browser push, email). Each try is a row
 * that moves PENDING -> PROCESSING -> SENT, or RETRYING -> FAILED / EXPIRED, so a failure is visible and never undoes
 * what caused the notification. SENT means the provider accepted it; nothing here claims a device showed or sounded it.
 */
import webpush from "web-push";
import type { NotificationChannel } from "@prisma/client";
import { isPlaceholderEmail } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000];
const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
const EXPIRE_AFTER_MS = 24 * 3_600_000;
const text = (v: string | undefined): string | null => (v && v.trim() ? v.trim() : null);

export function pushConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = text(process.env["VAPID_PUBLIC_KEY"]);
  const privateKey = text(process.env["VAPID_PRIVATE_KEY"]);
  const subject = text(process.env["VAPID_SUBJECT"]);
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export function emailConfig(): { key: string; from: string } | null {
  const key = text(process.env["RESEND_API_KEY"]);
  const from = text(process.env["EMAIL_FROM"]);
  return key && from ? { key, from } : null;
}

export interface NotifyInput {
  kind: string;
  title: string;
  body: string;
  sender: string;
  link: string;
  ticketId?: string | null;
  /** Also email it, when email is set up and the person has a real address. */
  email?: { subject: string } | null;
}

/** Creates the in-app notifications and their delivery tries, then attempts the deliveries straight away. */
export async function notify(userIds: string[], input: NotifyInput): Promise<string[]> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return [];
  const users = await prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, email: true, _count: { select: { pushSubscriptions: true } } } });
  const push = pushConfig() !== null;
  const mail = emailConfig() !== null;
  const deliveries: string[] = [];
  for (const u of users) {
    const channels: NotificationChannel[] = [];
    if (push && u._count.pushSubscriptions > 0) channels.push("PUSH");
    if (mail && input.email && !isPlaceholderEmail(u.email)) channels.push("EMAIL");
    const n = await prisma.notification.create({
      data: {
        userId: u.id, kind: input.kind, title: input.title.slice(0, 120), body: input.body.slice(0, 240), sender: input.sender.slice(0, 80),
        link: input.link, ticketId: input.ticketId ?? null,
        deliveries: { create: channels.map((channel) => ({ channel })) },
      },
      include: { deliveries: { select: { id: true } } },
    });
    deliveries.push(...n.deliveries.map((d) => d.id));
    if (input.email) emailSubjects.set(n.id, input.email.subject);
  }
  if (deliveries.length) await processDeliveries({ ids: deliveries });
  return deliveries;
}

// The email subject is only needed while it is being sent the first time; a retry uses the title.
const emailSubjects = new Map<string, string>();

const escapeHtml = (v: string): string => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const origin = (): string => (process.env["APP_ORIGIN"] ?? process.env["WEB_ORIGIN"] ?? "").replace(/\/$/, "");

type Outcome = { ok: true } | { ok: false; retry: boolean; error: string };

/** Sends one email through Resend. Used for notifications and for guests, who have no account to notify. */
export async function sendEmail(to: string, subject: string, heading: string, body: string, link: string): Promise<Outcome> {
  const cfg = emailConfig();
  if (!cfg) return { ok: false, retry: false, error: "Email is not set up (RESEND_API_KEY, EMAIL_FROM)" };
  const url = `${origin()}${link}`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1a1a1a;background:#f6f6f7;padding:24px">
<div style="max-width:520px;margin:auto;background:#fff;border-radius:14px;padding:24px">
<p style="margin:0 0 6px;font-weight:800;color:#d5005f">Lazaada Support</p>
<h1 style="font-size:19px;margin:0 0 12px">${escapeHtml(heading)}</h1>
<p style="white-space:pre-wrap;line-height:1.55;margin:0 0 18px">${escapeHtml(body)}</p>
${origin() ? `<p><a href="${escapeHtml(url)}" style="background:#f5006e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-weight:600">Open the conversation</a></p>` : ""}
</div></body></html>`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: cfg.from, to: [to], subject, html, text: `${heading}\n\n${body}${origin() ? `\n\n${url}` : ""}` }),
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) return { ok: true };
    return { ok: false, retry: res.status === 429 || res.status >= 500, error: `Email provider answered HTTP ${res.status}` };
  } catch {
    return { ok: false, retry: true, error: "Email provider could not be reached" };
  }
}

async function sendPush(userId: string, payload: { title: string; body: string; url: string; tag: string }): Promise<Outcome> {
  const cfg = pushConfig();
  if (!cfg) return { ok: false, retry: false, error: "Browser push is not set up (VAPID keys)" };
  const subs = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subs.length === 0) return { ok: false, retry: false, error: "No browser has push switched on" };
  let delivered = 0;
  let temporary = "";
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey },
        TTL: 24 * 3600,
        urgency: "high",
        timeout: 8_000,
      });
      delivered++;
      await prisma.pushSubscription.update({ where: { id: s.id }, data: { lastSuccessAt: new Date() } });
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // 404 and 410: the browser withdrew the subscription (permission revoked, site data cleared). Forget it.
      if (status === 404 || status === 410) await prisma.pushSubscription.deleteMany({ where: { id: s.id } });
      else temporary = status ? `Push service answered HTTP ${status}` : "Push service could not be reached";
    }
  }
  if (delivered > 0) return { ok: true };
  return temporary ? { ok: false, retry: true, error: temporary } : { ok: false, retry: false, error: "Every subscription had expired and was removed" };
}

/** Works the queue: the given deliveries, or every one that is due. Safe to run from several places at once. */
export async function processDeliveries(opts: { ids?: string[]; limit?: number } = {}): Promise<{ sent: number; failed: number; retrying: number; expired: number }> {
  const now = new Date();
  const expired = await prisma.notificationDelivery.updateMany({
    where: { status: { in: ["PENDING", "RETRYING"] }, createdAt: { lt: new Date(now.getTime() - EXPIRE_AFTER_MS) } },
    data: { status: "EXPIRED", lastError: "Not delivered within 24 hours" },
  });
  const due = await prisma.notificationDelivery.findMany({
    where: { status: { in: ["PENDING", "RETRYING"] }, nextAttemptAt: { lte: now }, ...(opts.ids ? { id: { in: opts.ids } } : {}) },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 50,
    include: { notification: { include: { user: { select: { email: true } } } } },
  });
  const out = { sent: 0, failed: 0, retrying: 0, expired: expired.count };
  for (const d of due) {
    // claim it, so two workers never send the same try
    const claimed = await prisma.notificationDelivery.updateMany({ where: { id: d.id, status: d.status }, data: { status: "PROCESSING", attempts: { increment: 1 } } });
    if (claimed.count === 0) continue;
    const n = d.notification;
    const result = d.channel === "PUSH"
      ? await sendPush(n.userId, { title: n.title, body: n.body, url: n.link, tag: n.ticketId ?? n.id })
      : await sendEmail(n.user.email, emailSubjects.get(n.id) ?? n.title, n.title, n.body, n.link);
    emailSubjects.delete(n.id);
    const attempts = d.attempts + 1;
    if (result.ok) {
      out.sent++;
      await prisma.notificationDelivery.update({ where: { id: d.id }, data: { status: "SENT", lastError: null } });
    } else if (result.retry && attempts < MAX_ATTEMPTS) {
      out.retrying++;
      await prisma.notificationDelivery.update({ where: { id: d.id }, data: { status: "RETRYING", lastError: result.error, nextAttemptAt: new Date(Date.now() + BACKOFF_MS[attempts - 1]!) } });
    } else {
      out.failed++;
      await prisma.notificationDelivery.update({ where: { id: d.id }, data: { status: "FAILED", lastError: result.error } });
    }
  }
  return out;
}
