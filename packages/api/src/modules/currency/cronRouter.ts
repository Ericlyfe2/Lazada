import { timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { AppError } from "../../lib/errors.js";
import { fetchRatesOnce } from "../../jobs/fetchRates.js";
import { runPaymentsMaintenance } from "../../jobs/paymentsMaintenance.js";
import { processDeliveries } from "../notifications/service.js";
import { escalate } from "../support/service.js";
import { runDueJobs, scheduleDueJobs } from "../sourcing/jobs.js";
import { forgetUnused, indexPhotos } from "../imageSearch/photoIndex.js";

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

/** Reads the product photos that search by photo has not read yet, for up to ~45 seconds; what is left waits for the next run. */
export const imageIndexHandler: RequestHandler = async (req, res) => {
  assertCron(req);
  const forgotten = await forgetUnused();
  res.json({ ok: true, forgotten, ...(await indexPhotos({ limit: 1_000, budgetMs: 45_000, retry: true })) });
};
