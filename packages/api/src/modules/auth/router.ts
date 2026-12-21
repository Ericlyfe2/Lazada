import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { isPlaceholderEmail, normalizePhone, preferencesSchema, isCurrencyCode, DISPLAY_CURRENCIES, profileSchema, DEFAULT_DISPLAY_CURRENCY, passwordProblem, type AdminRole, type MePayload } from "@lazaada/shared";
import { env, facebookConfigured } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { AppError, parse, requireUser } from "../../lib/errors.js";
import { clientIp, userAgentOf } from "../../lib/clientContext.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { mergeGuestCart } from "../cart/service.js";
import { clearSession, sessionClaim } from "./session.js";
import { phoneAuthRouter } from "./phone.js";
import { notify } from "../notifications/service.js";

// Sign-up, sign-in, verification and password reset happen in Neon Auth; these routes cover
// the shop's side of an account: its profile, display currency and guest-cart merge.
export const authRouter = Router();
authRouter.use(phoneAuthRouter);

type MeRow = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  displayCurrency: "USD" | "GHS" | "GBP";
  isAdmin: boolean;
  adminRole: string | null;
};

function me(u: MeRow): MePayload {
  return {
    id: u.id,
    email: isPlaceholderEmail(u.email) ? "" : u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    phone: u.phone,
    displayCurrency: u.displayCurrency,
    isAdmin: u.isAdmin,
    adminRole: (u.adminRole as AdminRole | null) ?? null,
  };
}

/** Which social providers this deployment can actually complete, so the UI never shows a dead button. */
authRouter.get("/auth/providers", (_req, res) => {
  res.json({ google: Boolean(env.NEON_AUTH_BASE_URL), facebook: facebookConfigured(env) });
});

/** Clears the shop session cookie set by Facebook sign-in. Neon's session is ended by the SDK. */
authRouter.post("/auth/logout", async (req, res) => {
  // The cookie is a self-contained token, so deleting it in the browser would leave a copy valid for 30 days. Raising the
  // account's session version ends every copy (it also signs this account out of its other devices). Only the version the
  // cookie carries is raised, so a stale cookie cannot sign someone out twice.
  const claim = await sessionClaim(req);
  if (claim) await prisma.user.updateMany({ where: { id: claim.userId, sessionVersion: claim.sessionVersion }, data: { sessionVersion: { increment: 1 } } });
  clearSession(res);
  res.status(204).end();
});

/** Called once after signing in, verifying an email or completing an OAuth redirect. */
authRouter.post("/auth/session", rateLimit(30, 60_000), async (req, res) => {
  const id = requireUser(req);
  await mergeGuestCart(req, res, id);
  // Every sign-in resets the saved display currency to the default; the web app keeps showing what the shopper chose.
  const user = await prisma.user.update({
    where: { id },
    data: { displayCurrency: DEFAULT_DISPLAY_CURRENCY, lastLoginAt: new Date() },
  });
  // Record where this sign-in came from, for the admin security view. Best-effort: a logging failure must
  // never block the sign-in itself, and no credential or token is stored.
  try {
    await prisma.loginEvent.create({ data: { userId: id, ip: clientIp(req), userAgent: userAgentOf(req) } });
  } catch {
    // ignore: the session is already established
  }
  res.json(me(user));
});

authRouter.get("/me", rateLimit(180, 60_000), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: requireUser(req) } });
  // Our Facebook cookie can outlive the account it names; treat that as signed out.
  if (!user) throw new AppError(401, "UNAUTHENTICATED", "Sign in required");
  res.json(me(user));
});

authRouter.patch("/me/preferences", rateLimit(60, 60_000), async (req, res) => {
  const { displayCurrency } = parse(preferencesSchema, req.body);
  if (!isCurrencyCode(displayCurrency) || !DISPLAY_CURRENCIES.includes(displayCurrency)) throw new AppError(400, "CURRENCY_UNSUPPORTED", "Prices can be shown in US dollars or Ghana cedis");
  const user = await prisma.user.update({ where: { id: requireUser(req) }, data: { displayCurrency } });
  res.json(me(user));
});

/** Names and phone live in our database; Neon Auth keeps the credential fields. */
authRouter.patch("/auth/profile", rateLimit(30, 60_000), async (req, res) => {
  const profile = parse(profileSchema, req.body);
  const id = requireUser(req);
  const phone = profile.phone ? normalizePhone(profile.phone) : null;
  const current = await prisma.user.findUnique({ where: { id }, select: { email: true } });
  // A phone-only account signs in with its number, so the number cannot be removed.
  if (!phone && current && isPlaceholderEmail(current.email)) throw new AppError(400, "PHONE_REQUIRED", "This account signs in with its mobile number, so it cannot be removed.");
  try {
    const user = await prisma.user.update({
      where: { id },
      data: { firstName: profile.firstName, lastName: profile.lastName, phone: phone?.ok ? phone.key : null, phoneKey: phone?.ok ? phone.key : null },
    });
    res.json(me(user));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new AppError(409, "PHONE_TAKEN", "That mobile number belongs to another account.");
    throw err;
  }
});


// Admin-issued password reset link (single-use token). Public endpoint but generic errors.
authRouter.get("/auth/password-reset/confirm", rateLimit(20, 60_000), async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  if (!token) return res.json({ valid: false });
  const { getPasswordResetTokenState } = await import("../admin/userManagement.js");
  res.json(await getPasswordResetTokenState(token));
});

authRouter.post("/auth/password-reset/confirm", rateLimit(10, 60_000), async (req, res) => {
  const body = parse(z.object({ token: z.string().min(10).max(500), password: z.string().min(1).max(200) }).strict(), req.body);
  const problem = passwordProblem(body.password);
  if (problem) throw new AppError(400, "WEAK_PASSWORD", problem);
  const { consumePasswordResetToken } = await import("../admin/userManagement.js");
  const { hashPassword } = await import("../../lib/passwordHash.js");
  const { userId } = await consumePasswordResetToken(body.token, await hashPassword(body.password));
  // an account alert on the member's other signed-in devices; never blocks the reset
  await notify([userId], { kind: "ACCOUNT_PASSWORD_CHANGED", title: "Your password was changed", body: "If this was not you, contact Lazaada support straight away.", sender: "Lazaada Account", link: "/support" }).catch(() => undefined);
  res.json({ ok: true });
});
