/**
 * The scheduled retry run: works the notification queue and the WhatsApp queue in small batches. One run at a time,
 * across every server instance, through a lease on the RETRIES row; a run that finds the lease taken records itself as
 * skipped and does nothing. Every run, including a skipped one, leaves a row in communication_runs.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { processDeliveries } from "../notifications/service.js";
import { processWhatsAppQueue } from "../support/whatsapp.js";
import { isActive } from "./channels.js";

/** Longer than a run can take (serverless functions stop well before), so a crashed run frees the lease by itself. */
const LEASE_MS = 2 * 60_000;
const BATCH = 100;

export type RunTrigger = "cron" | "manual" | "opportunistic";

async function takeLease(): Promise<boolean> {
  const now = new Date();
  await prisma.communicationChannelState.upsert({ where: { channel: "RETRIES" }, create: { channel: "RETRIES" }, update: {} });
  const got = await prisma.communicationChannelState.updateMany({
    where: { channel: "RETRIES", OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
    data: { leaseUntil: new Date(now.getTime() + LEASE_MS) },
  });
  return got.count === 1;
}

async function releaseLease(): Promise<void> {
  await prisma.communicationChannelState.updateMany({ where: { channel: "RETRIES" }, data: { leaseUntil: null } });
}

/**
 * Runs the queues once. A scheduled or opportunistic run needs "Scheduled retries" switched on; a person pressing
 * "Run now" does not, so a stuck queue can always be cleared by hand.
 */
export async function runRetries(trigger: RunTrigger): Promise<{ id: string; ok: boolean; skipped?: string; summary?: Record<string, unknown> }> {
  if (trigger !== "manual" && !(await isActive("RETRIES"))) {
    const r = await prisma.communicationRun.create({ data: { trigger, finishedAt: new Date(), ok: true, summary: { skipped: "Scheduled retries are switched off" } } });
    return { id: r.id, ok: true, skipped: "Scheduled retries are switched off" };
  }
  if (!(await takeLease())) {
    const r = await prisma.communicationRun.create({ data: { trigger, finishedAt: new Date(), ok: true, summary: { skipped: "Another run is in progress" } } });
    return { id: r.id, ok: true, skipped: "Another run is in progress" };
  }
  const run = await prisma.communicationRun.create({ data: { trigger } });
  try {
    const notifications = await processDeliveries({ limit: BATCH });
    const whatsapp = await processWhatsAppQueue(BATCH);
    const summary = { notifications, whatsapp };
    await prisma.communicationRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), ok: true, summary: summary as unknown as Prisma.InputJsonObject } });
    await prisma.communicationChannelState.update({ where: { channel: "RETRIES" }, data: { lastSuccessAt: new Date() } });
    return { id: run.id, ok: true, summary };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await prisma.communicationRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), ok: false, error } });
    await prisma.communicationChannelState.update({ where: { channel: "RETRIES" }, data: { lastError: error, lastErrorAt: new Date() } });
    return { id: run.id, ok: false };
  } finally {
    await releaseLease();
  }
}

let lastOpportunistic = 0;

/**
 * While staff have the support inbox open, retries also run every couple of minutes from those requests, so a free
 * hosting plan that allows only a daily cron still retries on time during working hours. Never delays the request.
 */
export function maybeRunInBackground(): void {
  const now = Date.now();
  if (now - lastOpportunistic < 2 * 60_000) return;
  lastOpportunistic = now;
  void (async () => {
    const due = (await prisma.notificationDelivery.count({ where: { status: { in: ["PENDING", "RETRYING"] }, nextAttemptAt: { lte: new Date() } } }))
      + (await prisma.whatsAppOutbound.count({ where: { status: { in: ["pending", "retrying"] }, nextAttemptAt: { lte: new Date() } } }));
    if (due > 0) await runRetries("opportunistic");
  })().catch(() => undefined);
}
