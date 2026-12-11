import { Router } from "express";
import { preferencesSchema, isCurrencyCode, profileSchema, DEFAULT_DISPLAY_CURRENCY, type AdminRole, type MePayload } from "@lazaada/shared";
import { env, facebookConfigured } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { AppError, parse, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { mergeGuestCart } from "../cart/service.js";
import { clearSession } from "./session.js";

// Sign-up, sign-in, verification and password reset happen in Neon Auth; these routes cover
// the shop's side of an account: its profile, display currency and guest-cart merge.
export const authRouter = Router();

type MeRow = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  displayCurrency: "GHS" | "USD" | "GBP";
  isAdmin: boolean;
  adminRole: string | null;
};

function me(u: MeRow): MePayload {
  return {
    id: u.id,
    email: u.email,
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
authRouter.post("/auth/logout", (_req, res) => {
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
  if (!isCurrencyCode(displayCurrency)) throw new AppError(400, "CURRENCY_UNSUPPORTED", "Unsupported currency");
  const user = await prisma.user.update({ where: { id: requireUser(req) }, data: { displayCurrency } });
  res.json(me(user));
});

/** Names and phone live in our database; Neon Auth keeps the credential fields. */
authRouter.patch("/auth/profile", rateLimit(30, 60_000), async (req, res) => {
  const profile = parse(profileSchema, req.body);
  const user = await prisma.user.update({
    where: { id: requireUser(req) },
    data: {
      firstName: profile.firstName,
      lastName: profile.lastName,
      phone: profile.phone ? profile.phone : null,
    },
  });
  res.json(me(user));
});
