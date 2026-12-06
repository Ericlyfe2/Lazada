import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";

/** Tiny in-memory fixed-window limiter, for auth routes. */
export function rateLimit(max: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, _res, next) => {
    if (process.env["NODE_ENV"] === "test") return next();
    const k = req.ip ?? "unknown";
    const now = Date.now();
    const h = hits.get(k);
    if (!h || h.resetAt < now) hits.set(k, { count: 1, resetAt: now + windowMs });
    else if (++h.count > max) throw new AppError(429, "RATE_LIMITED", "Too many requests");
    next();
  };
}
