import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { AppError } from "../../lib/errors.js";
import { fetchRatesOnce } from "../../jobs/fetchRates.js";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Vercel Cron target. Vercel sends `Authorization: Bearer $CRON_SECRET`; with no secret configured it refuses. */
export const fxRefreshHandler: RequestHandler = async (req, res) => {
  const secret = process.env["CRON_SECRET"];
  if (!secret) throw new AppError(503, "CRON_DISABLED", "CRON_SECRET is not configured");
  if (!safeEqual(req.header("authorization") ?? "", `Bearer ${secret}`)) throw new AppError(401, "UNAUTHORIZED", "Invalid cron credentials");
  await fetchRatesOnce();
  res.json({ ok: true });
};
