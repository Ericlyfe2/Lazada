import { timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { AppError } from "../../lib/errors.js";
import { fetchRatesOnce } from "../../jobs/fetchRates.js";
import { runPaymentsMaintenance } from "../../jobs/paymentsMaintenance.js";
import { processDeliveries } from "../notifications/service.js";
import { escalate } from "../support/service.js";
import { generateProducts, rng } from "../../db/catalog.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { prisma } from "../../db/prisma.js";
import { runDueJobs, scheduleDueJobs } from "../sourcing/jobs.js";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Vercel sends `Authorization: Bearer $CRON_SECRET`; with no secret configured every cron route refuses. */
export function assertCron(req: Request): void {
  const secret = process.env["CRON_SECRET"];
  if (!secret) throw new AppError(503, "CRON_DISABLED", "CRON_SECRET is not configured");
  if (!safeEqual(req.header("authorization") ?? "", `Bearer ${secret}`)) throw new AppError(401, "UNAUTHORIZED", "Invalid cron credentials");
}

export const fxRefreshHandler: RequestHandler = async (req, res) => {
  assertCron(req);
  await fetchRatesOnce();
  res.json({ ok: true });
};

const NEW_PER_CATEGORY = 6;

/** Daily drop of fresh dummy products (8 categories x 6). Safe to call twice in a day: the second call is a no-op. */
export const newArrivalsHandler: RequestHandler = async (req, res) => {
  assertCron(req);
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const tag = `d${day}`;
  const already = await prisma.product.count({ where: { slug: { contains: `-${tag}-` } } });
  if (already > 0) return void res.json({ ok: true, created: 0, note: "already dropped today" });
  const created = await generateProducts(prisma, { perCategory: NEW_PER_CATEGORY, rand: rng(Number(day)), tag });
  await bumpFeedVersion();
  res.json({ ok: true, created });
};

/** Reconciles payments, closes abandoned attempts and reports discrepancies. Safe to call as often as wanted. */
export const paymentsMaintenanceHandler: RequestHandler = async (req, res) => {
  assertCron(req);
  const payments = await runPaymentsMaintenance();
  // the same daily run retries notifications that could not be delivered and raises support conversations left waiting
  const notifications = await processDeliveries({ limit: 200 });
  const escalated = await escalate();
  res.json({ ok: true, ...payments, notifications, escalated });
};

/** Queues the scheduled supplier syncs that are due, then works the job queue for up to ~45 seconds. Safe to call as often as wanted. */
export const sourcingHandler: RequestHandler = async (req, res) => {
  assertCron(req);
  const queued = await scheduleDueJobs(new Date());
  res.json({ ok: true, queued, ...(await runDueJobs({ budgetMs: 45_000 })) });
};
