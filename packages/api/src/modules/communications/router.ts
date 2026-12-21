/**
 * Admin Communications: the four outside systems in one place. Looking needs `support:manage`; checking a provider,
 * switching a channel, sending tests and touching the queue need `settings:manage`. Values of settings are never sent,
 * only their names when missing.
 */
import { Router, type Request, type RequestHandler } from "express";
import { COMM_CHANNELS, commJobActionSchema, commJobsQuerySchema, commToggleSchema, whatsappTestSchema, type CommChannel, type CommJobDto, type CommRunDto } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { notify, processDeliveries } from "../notifications/service.js";
import { processWhatsAppQueue, sendWhatsAppTest } from "../support/whatsapp.js";
import { activePush, activeWhatsApp, channelDto, setEnabled, verifyChannel } from "./channels.js";
import { runRetries } from "./runner.js";

export const communicationsRouter = Router();
const view = requirePermission("support:manage");
const change = requirePermission("settings:manage");

const WEEK = () => new Date(Date.now() - 7 * 86_400_000);
const count = (rows: { status: string; _count: { _all: number } }[]): Record<string, number> =>
  Object.fromEntries(rows.map((r) => [r.status.toLowerCase(), r._count._all]));

async function stats(ch: CommChannel): Promise<Record<string, number>> {
  if (ch === "WHATSAPP") {
    const rows = await prisma.whatsAppOutbound.groupBy({ by: ["status"], where: { createdAt: { gte: WEEK() } }, _count: { _all: true } });
    return count(rows);
  }
  if (ch === "VOICE") {
    const rows = await prisma.supportCall.groupBy({ by: ["status"], where: { createdAt: { gte: WEEK() } }, _count: { _all: true } });
    return count(rows);
  }
  if (ch === "PUSH") {
    const rows = await prisma.notificationDelivery.groupBy({ by: ["status"], where: { channel: "PUSH", createdAt: { gte: WEEK() } }, _count: { _all: true } });
    return { ...count(rows), devices: await prisma.pushSubscription.count() };
  }
  const [waiting, failed, runs, failedRuns] = await Promise.all([
    prisma.notificationDelivery.count({ where: { status: { in: ["PENDING", "RETRYING"] } } }).then(async (n) => n + (await prisma.whatsAppOutbound.count({ where: { status: { in: ["pending", "retrying"] } } }))),
    prisma.notificationDelivery.count({ where: { status: "FAILED", updatedAt: { gte: WEEK() } } }).then(async (n) => n + (await prisma.whatsAppOutbound.count({ where: { status: "failed", updatedAt: { gte: WEEK() } } }))),
    prisma.communicationRun.count({ where: { startedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
    prisma.communicationRun.count({ where: { ok: false, startedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  ]);
  return { waiting, failed, runs24h: runs, failedRuns24h: failedRuns };
}

const channelParam = (req: Request): CommChannel => {
  const ch = param(req, "channel").toUpperCase();
  if (!(COMM_CHANNELS as readonly string[]).includes(ch)) throw new AppError(404, "NOT_FOUND", "No such channel");
  return ch as CommChannel;
};

communicationsRouter.get("/communications/channels", view, async (_req, res) => {
  const origin = (process.env["APP_ORIGIN"] ?? "").replace(/\/$/, "");
  const items = await Promise.all(COMM_CHANNELS.map(async (ch) => channelDto(ch, await stats(ch))));
  res.json({
    items,
    // addresses to register with each provider, and identifiers that are not secret
    setup: {
      whatsappWebhook: origin ? `${origin}/api/v1/support/webhooks/whatsapp` : null,
      whatsappPhoneNumberId: process.env["WHATSAPP_PHONE_NUMBER_ID"]?.trim() || null,
      whatsappBusinessAccountId: process.env["WHATSAPP_BUSINESS_ACCOUNT_ID"]?.trim() || null,
      twimlUrl: origin ? `${origin}/api/v1/support/voice/twiml` : null,
      cronPath: "/api/v1/internal/communications",
    },
  });
});

communicationsRouter.post("/communications/channels/:channel/verify", change, rateLimit(10, 60_000), async (req, res) => {
  const ch = channelParam(req);
  const r = await verifyChannel(ch, requireUser(req));
  res.json({ ...r, channel: await channelDto(ch, await stats(ch)) });
});

communicationsRouter.put("/communications/channels/:channel", change, async (req, res) => {
  const ch = channelParam(req);
  const { enabled } = parse(commToggleSchema, req.body);
  await setEnabled(ch, enabled, requireUser(req));
  res.json(await channelDto(ch, await stats(ch)));
});

/** A WhatsApp test to a number staff type: the approved template, through the same queue as real replies. */
communicationsRouter.post("/communications/whatsapp/test", change, rateLimit(5, 60_000), async (req, res) => {
  const { to } = parse(whatsappTestSchema, req.body);
  if (!(await activeWhatsApp())) throw new AppError(409, "WHATSAPP_NOT_ACTIVE", "Check WhatsApp and switch it on before sending a test");
  const o = await sendWhatsAppTest(to, requireUser(req));
  res.json({ id: o.id, status: o.status, error: o.lastError, waMessageId: o.waMessageId });
});

/** A push test to the browsers of the staff member asking. */
communicationsRouter.post("/communications/push/test", change, rateLimit(5, 60_000), async (req, res) => {
  const me = requireUser(req);
  if (!(await activePush())) throw new AppError(409, "PUSH_NOT_ACTIVE", "Check browser push and switch it on before sending a test");
  if ((await prisma.pushSubscription.count({ where: { userId: me } })) === 0) throw new AppError(409, "NO_DEVICE", "Turn on notifications in this browser first (Support settings, Alerts)");
  const [id] = await notify([me], { kind: "TEST", title: "Test notification", body: "Browser push from Lazaada is working on this device.", sender: "Lazaada", link: "/admin/communications" });
  const d = id ? await prisma.notificationDelivery.findUnique({ where: { id } }) : null;
  res.json({ status: d?.status ?? "NOT_CREATED", error: d?.lastError ?? null });
});

// ---- The queue

const WAITING_N = ["PENDING", "RETRYING", "PROCESSING"] as const;
const WAITING_W = ["pending", "retrying", "processing"];

communicationsRouter.get("/communications/jobs", view, async (req, res) => {
  const q = parse(commJobsQuerySchema, req.query);
  const nStatus = q.status === "all" ? undefined : q.status === "waiting" ? { in: [...WAITING_N] } : { in: q.status === "failed" ? ["FAILED" as const, "EXPIRED" as const] : q.status === "sent" ? ["SENT" as const] : ["CANCELLED" as const] };
  const wStatus = q.status === "all" ? undefined : q.status === "waiting" ? { in: WAITING_W } : { in: q.status === "failed" ? ["failed"] : q.status === "sent" ? ["sent", "delivered", "read"] : ["cancelled"] };
  const [n, w] = await Promise.all([
    q.source === "WHATSAPP" ? [] : prisma.notificationDelivery.findMany({
      where: nStatus ? { status: nStatus } : {}, orderBy: { updatedAt: "desc" }, take: 50,
      include: { notification: { select: { title: true, kind: true, user: { select: { email: true } } } } },
    }),
    q.source === "NOTIFICATION" ? [] : prisma.whatsAppOutbound.findMany({ where: wStatus ? { status: wStatus } : {}, orderBy: { updatedAt: "desc" }, take: 50 }),
  ]);
  const items: CommJobDto[] = [
    ...n.map((d) => ({
      id: d.id, source: "NOTIFICATION" as const, channel: d.channel, status: d.status.toLowerCase(), attempts: d.attempts,
      nextAttemptAt: d.nextAttemptAt.toISOString(), lastError: d.lastError, reference: `${d.notification.kind}: ${d.notification.title}`,
      to: d.notification.user.email, createdAt: d.createdAt.toISOString(), updatedAt: d.updatedAt.toISOString(),
      canRetry: d.status === "FAILED" || d.status === "EXPIRED", canCancel: d.status === "PENDING" || d.status === "RETRYING",
    })),
    ...w.map((o) => ({
      id: o.id, source: "WHATSAPP" as const, channel: o.kind === "TEST" ? "WHATSAPP TEST" : "WHATSAPP", status: o.status, attempts: o.attempts,
      nextAttemptAt: o.nextAttemptAt.toISOString(), lastError: o.lastError, reference: o.kind === "TEST" ? "Test message" : "Support reply",
      // the number is shown shortened: enough to tell messages apart
      to: o.to.length > 4 ? `…${o.to.slice(-4)}` : o.to, createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString(),
      canRetry: o.status === "failed" && o.kind === "REPLY", canCancel: o.status === "pending" || o.status === "retrying",
    })),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 80);
  res.json({ items });
});

/** Sends a failed try again now. For WhatsApp this is a person's decision after checking it did not arrive. */
communicationsRouter.post("/communications/jobs/:id/retry", change, rateLimit(30, 60_000), async (req, res) => {
  const { source } = parse(commJobActionSchema, req.body);
  const id = param(req, "id");
  if (source === "NOTIFICATION") {
    const r = await prisma.notificationDelivery.updateMany({ where: { id, status: { in: ["FAILED", "EXPIRED"] } }, data: { status: "RETRYING", attempts: 0, nextAttemptAt: new Date(), createdAt: new Date() } });
    if (r.count === 0) throw new AppError(409, "NOT_RETRYABLE", "Only a failed or expired try can be sent again");
    await processDeliveries({ ids: [id] });
    const d = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id } });
    return void res.json({ status: d.status.toLowerCase(), error: d.lastError });
  }
  const r = await prisma.whatsAppOutbound.updateMany({ where: { id, status: "failed", kind: "REPLY" }, data: { status: "retrying", nextAttemptAt: new Date() } });
  if (r.count === 0) throw new AppError(409, "NOT_RETRYABLE", "Only a failed support reply can be sent again");
  await processWhatsAppQueue(1);
  const o = await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id } });
  res.json({ status: o.status, error: o.lastError });
});

communicationsRouter.post("/communications/jobs/:id/cancel", change, async (req, res) => {
  const { source } = parse(commJobActionSchema, req.body);
  const id = param(req, "id");
  requireUser(req);
  const r = source === "NOTIFICATION"
    ? await prisma.notificationDelivery.updateMany({ where: { id, status: { in: ["PENDING", "RETRYING"] } }, data: { status: "CANCELLED", lastError: "Cancelled by staff" } })
    : await prisma.whatsAppOutbound.updateMany({ where: { id, status: { in: ["pending", "retrying"] } }, data: { status: "cancelled", lastError: "Cancelled by staff" } });
  if (r.count === 0) throw new AppError(409, "NOT_CANCELLABLE", "Only a waiting try can be cancelled");
  if (source === "WHATSAPP") {
    const o = await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id } });
    if (o.supportMessageId) await prisma.supportMessage.update({ where: { id: o.supportMessageId }, data: { externalStatus: "failed", externalError: "Cancelled by staff" } });
  }
  res.json({ status: "cancelled" });
});

communicationsRouter.get("/communications/runs", view, async (_req, res) => {
  const rows = await prisma.communicationRun.findMany({ orderBy: { startedAt: "desc" }, take: 30 });
  const items: CommRunDto[] = rows.map((r) => ({
    id: r.id, trigger: r.trigger, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
    ok: r.ok, summary: (r.summary as Record<string, unknown> | null) ?? null, error: r.error,
  }));
  res.json({ items });
});

communicationsRouter.post("/communications/runs", change, rateLimit(6, 60_000), async (_req, res) => {
  res.json(await runRetries("manual"));
});

/** The scheduler's entry point: Vercel Cron and the GitHub workflow call it with the CRON_SECRET bearer token. */
export const communicationsCronHandler = (assertCron: (req: Request) => void): RequestHandler => async (req, res) => {
  assertCron(req);
  res.json(await runRetries("cron"));
};
