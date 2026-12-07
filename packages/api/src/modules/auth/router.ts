import { Router } from "express";
import { preferencesSchema, isCurrencyCode, type MePayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, parse, requireUser } from "../../lib/errors.js";
import { mergeGuestCart } from "../cart/service.js";

// Sign-up, sign-in and sign-out happen in Neon Auth; these routes cover the shop's side of an account.
export const authRouter = Router();

function me(u: { id: string; email: string; displayCurrency: "GHS" | "USD" | "GBP"; isAdmin: boolean }): MePayload {
  return { id: u.id, email: u.email, displayCurrency: u.displayCurrency, isAdmin: u.isAdmin };
}

/** Called once after signing in or up. */
authRouter.post("/auth/session", async (req, res) => {
  const id = requireUser(req);
  await mergeGuestCart(req, res, id);
  // Every sign-in resets the display currency to cedis; the shopper can switch afterwards.
  res.json(me(await prisma.user.update({ where: { id }, data: { displayCurrency: "GHS" } })));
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
