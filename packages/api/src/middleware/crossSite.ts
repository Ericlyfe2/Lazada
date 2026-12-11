import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { AppError } from "../lib/errors.js";

/**
 * Refuses a change that a browser says was started by another website, unless that origin is on the CORS list. The
 * sign-in and cart cookies are SameSite=Lax already; this is the second lock. Provider callbacks and scripts send no
 * `Sec-Fetch-Site` header and are unaffected.
 */
export const refuseCrossSiteWrites: RequestHandler = (req, _res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.header("sec-fetch-site") === "cross-site" && !env.CORS_ORIGIN.split(",").includes(req.header("origin") ?? "")) {
    throw new AppError(403, "CROSS_SITE_BLOCKED", "This request was started by another website");
  }
  next();
};
