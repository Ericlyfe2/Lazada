import type { Request, Response } from "express";
import { SignJWT, jwtVerify } from "jose";
import { env } from "../../config/env.js";

/**
 * A shop session for sign-in paths that Neon Auth does not handle (Facebook Login / phone auth).
 * It is a short-lived signed JWT in an httpOnly cookie, so the browser never sees the token.
 * `sv` carries the user's sessionVersion so admins can revoke these sessions server-side.
 */
export const SESSION_COOKIE = "lz_session";
const ISSUER = "lazaada";
const AUDIENCE = "lazaada-session";
const TTL_SECONDS = 30 * 86_400;

const key = new TextEncoder().encode(env.JWT_SECRET);

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env.NODE_ENV === "production",
    path: "/",
    maxAge: TTL_SECONDS * 1000,
  };
}

export async function issueSession(res: Response, userId: string, sessionVersion = 0): Promise<void> {
  const token = await new SignJWT({ typ: "session", sv: sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${TTL_SECONDS}s`)
    .sign(key);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
}

export type SessionClaim = { userId: string; sessionVersion: number };

/** The signed-in user id + session version from our own session cookie, or undefined. */
export async function sessionClaim(req: Request): Promise<SessionClaim | undefined> {
  const token = (req.cookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE];
  if (typeof token !== "string" || token.length === 0) return undefined;
  try {
    const { payload } = await jwtVerify(token, key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
    if (payload["typ"] !== "session" || typeof payload.sub !== "string") return undefined;
    const sv = typeof payload["sv"] === "number" && Number.isInteger(payload["sv"]) ? payload["sv"] : 0;
    return { userId: payload.sub, sessionVersion: sv };
  } catch {
    return undefined;
  }
}

/** Back-compat helper. */
export async function sessionUserId(req: Request): Promise<string | undefined> {
  return (await sessionClaim(req))?.userId;
}

export function clearSession(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

