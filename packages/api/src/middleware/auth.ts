import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { AppError } from "../lib/errors.js";

export function signAccessToken(userId: string): string {
  return jwt.sign({ sub: userId }, env.JWT_SECRET, { expiresIn: "15m" });
}

/** Sets req.userId when a valid bearer token is present; never rejects. */
export const optionalAuth: RequestHandler = (req, _res, next) => {
  req.userId = undefined;
  const header = req.header("authorization");
  if (header?.startsWith("Bearer ")) {
    try {
      const payload = jwt.verify(header.slice(7), env.JWT_SECRET);
      if (typeof payload === "object" && typeof payload.sub === "string") req.userId = payload.sub;
    } catch {
      throw new AppError(401, "TOKEN_INVALID", "Access token invalid or expired");
    }
  }
  next();
};
