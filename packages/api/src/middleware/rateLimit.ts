import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";

/**
 * Tiny in-memory fixed-window limiter, per client address. Tests skip it so suites that make hundreds of calls
 * are not throttled; set RATE_LIMIT_IN_TEST=1 to switch it on for a test that checks the limit itself.
 */
export function rateLimit(max: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, _res, next) => {
    if (process.env["NODE_ENV"] === "test" && process.env["RATE_LIMIT_IN_TEST"] !== "1") return next();
    // The browser suite signs in many accounts from one address in a minute. It starts its own API with this switch;
    // it is ignored in production, so a stray setting cannot turn the limits off for real traffic.
    if (process.env["RATE_LIMIT_OFF"] === "1" && process.env["NODE_ENV"] !== "production") return next();
    const k = req.ip ?? "unknown";
    const now = Date.now();
    const h = hits.get(k);
    if (!h || h.resetAt < now) hits.set(k, { count: 1, resetAt: now + windowMs });
    else if (++h.count > max) throw new AppError(429, "RATE_LIMITED", "Too many requests");
    next();
  };
}
