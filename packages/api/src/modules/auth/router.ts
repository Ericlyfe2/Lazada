import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import argon2 from "argon2";
import { loginSchema, preferencesSchema, registerSchema, isCurrencyCode, type MePayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { AppError, parse, requireUser } from "../../lib/errors.js";
import { signAccessToken } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { mergeGuestCart } from "../cart/service.js";

export const authRouter = Router();
const REFRESH_COOKIE = "refresh_token";
const REFRESH_DAYS = 30;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function issueSession(req: Request, res: Response, userId: string) {
  const token = randomBytes(32).toString("hex");
  await prisma.refreshToken.create({
    data: { userId, tokenHash: sha(token), expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000) },
  });
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/api/v1/auth",
    maxAge: REFRESH_DAYS * 86_400_000,
  });
  await mergeGuestCart(req, res, userId);
  return { accessToken: signAccessToken(userId) };
}

function me(u: { id: string; email: string; displayCurrency: "GHS" | "USD" | "GBP"; isAdmin: boolean }): MePayload {
  return { id: u.id, email: u.email, displayCurrency: u.displayCurrency, isAdmin: u.isAdmin };
}

authRouter.post("/auth/register", rateLimit(20, 60_000), async (req, res) => {
  const body = parse(registerSchema, req.body);
  const email = body.email.toLowerCase();
  if (await prisma.user.findUnique({ where: { email } })) {
    throw new AppError(409, "EMAIL_TAKEN", "An account with this email already exists");
  }
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await argon2.hash(body.password, { type: argon2.argon2id }),
    },
  });
  res.status(201).json({ ...(await issueSession(req, res, user.id)), user: me(user) });
});

authRouter.post("/auth/login", rateLimit(20, 60_000), async (req, res) => {
  const body = parse(loginSchema, req.body);
  const found = await prisma.user.findUnique({ where: { email: body.email.toLowerCase() } });
  if (!found || !(await argon2.verify(found.passwordHash, body.password))) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
  }
  // Every sign-in resets the display currency to cedis; the shopper can switch afterwards.
  const user = found.displayCurrency === "GHS" ? found : await prisma.user.update({ where: { id: found.id }, data: { displayCurrency: "GHS" } });
  res.json({ ...(await issueSession(req, res, user.id)), user: me(user) });
});

authRouter.post("/auth/refresh", async (req, res) => {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
  if (typeof raw !== "string") throw new AppError(401, "REFRESH_MISSING", "No refresh token");
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha(raw) } });
  if (!row) throw new AppError(401, "REFRESH_INVALID", "Refresh token invalid");
  if (row.revokedAt) {
    // Reuse of a rotated token: assume theft and kill the whole family.
    await prisma.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    throw new AppError(401, "REFRESH_REUSED", "Refresh token already used");
  }
  if (row.expiresAt < new Date()) throw new AppError(401, "REFRESH_EXPIRED", "Refresh token expired");
  await prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
  res.json(await issueSession(req, res, row.userId));
});

authRouter.post("/auth/logout", async (req, res) => {
  const raw = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
  if (typeof raw === "string") {
    await prisma.refreshToken.updateMany({ where: { tokenHash: sha(raw), revokedAt: null }, data: { revokedAt: new Date() } });
  }
  res.clearCookie(REFRESH_COOKIE, { path: "/api/v1/auth" });
  res.status(204).end();
});

authRouter.get("/me", async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: requireUser(req) } });
  if (!user) throw new AppError(401, "UNAUTHENTICATED", "Sign in required");
  res.json(me(user));
});

authRouter.patch("/me/preferences", async (req, res) => {
  const { displayCurrency } = parse(preferencesSchema, req.body);
  if (!isCurrencyCode(displayCurrency)) throw new AppError(400, "CURRENCY_UNSUPPORTED", "Unsupported currency");
  const user = await prisma.user.update({ where: { id: requireUser(req) }, data: { displayCurrency } });
  res.json(me(user));
});
