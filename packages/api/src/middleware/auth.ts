import type { RequestHandler } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { env } from "../config/env.js";
import { AppError } from "../lib/errors.js";
import { userIdFor } from "../modules/auth/users.js";

let keys: ReturnType<typeof createRemoteJWKSet> | undefined;

async function verify(token: string): Promise<JWTPayload> {
  const base = env.NEON_AUTH_BASE_URL;
  if (!base) throw new AppError(503, "AUTH_NOT_CONFIGURED", "Sign-in is not configured");
  keys ??= createRemoteJWKSet(new URL(`${base.replace(/\/$/, "")}/.well-known/jwks.json`));
  const { origin } = new URL(base);
  try {
    return (await jwtVerify(token, keys, { issuer: origin, audience: origin, algorithms: ["EdDSA"] })).payload;
  } catch {
    throw new AppError(401, "TOKEN_INVALID", "Access token invalid or expired");
  }
}

/** Sets req.userId (our users.id) when a Neon Auth bearer token is present; anonymous requests pass through. */
export const optionalAuth: RequestHandler = async (req, _res, next) => {
  req.userId = undefined;
  const header = req.header("authorization");
  if (header?.startsWith("Bearer ")) {
    const { sub, email, emailVerified, banned } = await verify(header.slice(7));
    if (!sub || typeof email !== "string" || banned === true) throw new AppError(401, "TOKEN_INVALID", "Access token invalid or expired");
    req.userId = await userIdFor(sub, email.toLowerCase(), emailVerified === true);
  }
  next();
};
