/** A signed-in person's own notifications and the browsers they get push alerts on. */
import { Router } from "express";
import { notificationsReadSchema, pushSubscriptionSchema, type NotificationDto } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { activePush } from "../communications/channels.js";
import { notify } from "./service.js";

export const notificationsRouter = Router();

notificationsRouter.get("/notifications", rateLimit(240, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30 }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  const refs = await prisma.supportTicket.findMany({ where: { id: { in: rows.flatMap((r) => (r.ticketId ? [r.ticketId] : [])) } }, select: { id: true, reference: true } });
  const items: NotificationDto[] = rows.map((r) => ({
    id: r.id, title: r.title, body: r.body, sender: r.sender, link: r.link, at: r.createdAt.toISOString(), read: r.readAt !== null,
    reference: refs.find((t) => t.id === r.ticketId)?.reference ?? null,
  }));
  res.json({ items, unread });
});

notificationsRouter.post("/notifications/read", rateLimit(120, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const b = parse(notificationsReadSchema, req.body);
  if (!b.all && !b.ids?.length) throw new AppError(400, "VALIDATION_ERROR", "Send ids or all");
  await prisma.notification.updateMany({ where: { userId, readAt: null, ...(b.all ? {} : { id: { in: b.ids ?? [] } }) }, data: { readAt: new Date() } });
  res.json({ unread: await prisma.notification.count({ where: { userId, readAt: null } }) });
});

/** The public half of the push key: browsers need it to subscribe. Without keys, push is reported as unavailable. */
notificationsRouter.get("/notifications/push", async (req, res) => {
  const cfg = await activePush();
  const devices = req.userId ? await prisma.pushSubscription.count({ where: { userId: req.userId } }) : 0;
  res.json({ configured: cfg !== null, publicKey: cfg?.publicKey ?? null, devices });
});

notificationsRouter.post("/notifications/push-subscriptions", rateLimit(20, 60_000), async (req, res) => {
  const userId = requireUser(req);
  if (!(await activePush())) throw new AppError(409, "PUSH_NOT_CONFIGURED", "Browser notifications are not switched on for this site yet");
  const b = parse(pushSubscriptionSchema, req.body);
  const userAgent = (req.header("user-agent") ?? "").slice(0, 200) || null;
  // one browser is one subscription; if it was signed in as someone else before, it now belongs to this account
  await prisma.pushSubscription.upsert({
    where: { endpoint: b.endpoint },
    create: { userId, endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, userAgent },
    update: { userId, p256dh: b.keys.p256dh, auth: b.keys.auth, userAgent },
  });
  res.status(201).json({ devices: await prisma.pushSubscription.count({ where: { userId } }) });
});

notificationsRouter.delete("/notifications/push-subscriptions", rateLimit(20, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const { endpoint } = parse(pushSubscriptionSchema.pick({ endpoint: true }), req.body);
  await prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
  res.json({ devices: await prisma.pushSubscription.count({ where: { userId } }) });
});

/** Sends a test alert to this person's own browsers and says what happened. */
notificationsRouter.post("/notifications/push-test", rateLimit(5, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const [deliveryId] = await notify([userId], { kind: "TEST", title: "Test notification", body: "Notifications from Lazaada are working on this device.", sender: "Lazaada", link: "/support" });
  const d = deliveryId ? await prisma.notificationDelivery.findUnique({ where: { id: deliveryId } }) : null;
  res.json({ status: d?.status ?? "NO_PUSH_DEVICE", error: d?.lastError ?? null });
});
