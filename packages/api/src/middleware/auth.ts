import type { RequestHandler } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { env } from "../config/env.js";
import { AppError } from "../lib/errors.js";
import { prisma } from "../db/prisma.js";
import { userIdFor } from "../modules/auth/users.js";
import { sessionClaim, clearSession } from "../modules/auth/session.js";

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

async function enforceAccountState(userId: string, req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1], sessionVersion?: number) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { status: true, deletedAt: true, sessionVersion: true },
  });
  if (!user || user.deletedAt || user.status !== "ACTIVE") {
    clearSession(res);
    req.userId = undefined;
    return false;
  }
  if (sessionVersion !== undefined && sessionVersion !== user.sessionVersion) {
    clearSession(res);
    req.userId = undefined;
    return false;
  }
  return true;
}

/**
 * Sets req.userId (our users.id) for a Neon Auth bearer token or our own session cookie.
 * Anonymous requests pass through. Disabled/deleted/revoked accounts are treated as signed out.
 */
export const optionalAuth: RequestHandler = async (req, res, next) => {
  req.userId = undefined;
  const header = req.header("authorization");
  if (header?.startsWith("Bearer ")) {
    const { sub, email, emailVerified, banned, name } = await verify(header.slice(7));
    if (!sub || typeof email !== "string" || banned === true) throw new AppError(401, "TOKEN_INVALID", "Access token invalid or expired");
    const userId = await userIdFor(sub, email.toLowerCase(), emailVerified === true, typeof name === "string" ? name : undefined);
    if (await enforceAccountState(userId, req, res)) req.userId = userId;
  } else {
    // Cookie-backed session (Facebook sign-in / phone auth).
    const claim = await sessionClaim(req);
    if (claim && (await enforceAccountState(claim.userId, req, res, claim.sessionVersion))) req.userId = claim.userId;
  }
  next();
};

