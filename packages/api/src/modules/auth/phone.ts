import { Router } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { normalizePhone, passwordProblem, placeholderEmail, isPlaceholderEmail } from "@lazaada/shared";
import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { AppError, parse } from "../../lib/errors.js";
import { hashPassword, verifyPassword } from "../../lib/passwordHash.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { mergeGuestCart } from "../cart/service.js";
import { issueSession } from "./session.js";

/**
 * Sign-up and sign-in with a mobile number. A number alone makes an account whose password the shop keeps (scrypt);
 * a number on an account that has an email signs in by asking Neon Auth, from this server, to check that password.
 * Either way the browser receives the same shop session cookie that Facebook sign-in uses.
 */
export const phoneAuthRouter = Router();

const phoneField = z.string().trim().max(40).transform((v, ctx) => {
  const r = normalizePhone(v);
  if (!r.ok) ctx.addIssue({ code: "custom", message: r.message });
  return r.ok ? r.key : "";
});
const TAKEN = () => new AppError(409, "PHONE_TAKEN", "That mobile number already has an account. Sign in instead.");

async function neonCheck(email: string, password: string): Promise<"ok" | "unverified" | "wrong"> {
  const base = env.NEON_AUTH_BASE_URL;
  if (!base) throw new AppError(503, "AUTH_NOT_CONFIGURED", "Sign-in is not configured");
  let res: Response;
  try {
    res = await fetch(`${base.replace(/\/$/, "")}/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.CORS_ORIGIN.split(",")[0] ?? "" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(503, "AUTH_UNAVAILABLE", "Sign-in is not available right now. Try again in a moment.");
  }
  if (res.ok) return "ok";
  if (res.status === 403) return "unverified";
  if (res.status >= 500 || res.status === 429) throw new AppError(503, "AUTH_UNAVAILABLE", "Sign-in is not available right now. Try again in a moment.");
  return "wrong";
}

/** Asked before an email sign-up, so a number that is taken is refused before any email account exists. */
phoneAuthRouter.post("/auth/phone/check", rateLimit(20, 60_000), async (req, res) => {
  const { phone } = parse(z.object({ phone: phoneField }).strict(), req.body);
  if (await prisma.user.findUnique({ where: { phoneKey: phone }, select: { id: true } })) throw TAKEN();
  res.json({ ok: true });
});

phoneAuthRouter.post("/auth/signup/phone", rateLimit(10, 60_000), async (req, res) => {
  const b = parse(z.object({ firstName: z.string().trim().min(1, "First name is required").max(60), lastName: z.string().trim().min(1, "Last name is required").max(60), phone: phoneField, password: z.string().max(200) }).strict(), req.body);
  const problem = passwordProblem(b.password);
  if (problem) throw new AppError(400, "WEAK_PASSWORD", problem);
  try {
    const user = await prisma.user.create({
      data: { email: placeholderEmail(b.phone), phone: b.phone, phoneKey: b.phone, passwordHash: await hashPassword(b.password), firstName: b.firstName, lastName: b.lastName },
      select: { id: true, sessionVersion: true },
    });
    await issueSession(res, user.id, user.sessionVersion);
    await mergeGuestCart(req, res, user.id);
    res.status(201).json({ ok: true });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw TAKEN();
    throw err;
  }
});

phoneAuthRouter.post("/auth/login/phone", rateLimit(10, 60_000), async (req, res) => {
  const b = parse(z.object({ phone: phoneField, password: z.string().min(1).max(200) }).strict(), req.body);
  const user = await prisma.user.findUnique({
    where: { phoneKey: b.phone },
    select: { id: true, email: true, authId: true, passwordHash: true, status: true, deletedAt: true, sessionVersion: true },
  });
  const wrong = new AppError(401, "INVALID_LOGIN", "Mobile number or password is incorrect.");
  if (!user || user.deletedAt || user.status !== "ACTIVE") {
    await verifyPassword(b.password, null);
    throw wrong;
  }
  if (user.passwordHash) {
    if (!(await verifyPassword(b.password, user.passwordHash))) throw wrong;
  } else if (user.authId && !isPlaceholderEmail(user.email)) {
    const result = await neonCheck(user.email, b.password);
    if (result === "unverified") throw new AppError(403, "EMAIL_NOT_VERIFIED", "Verify your email first: sign in with your email address and we will send a code.");
    if (result !== "ok") throw wrong;
  } else {
    // a Facebook-only account has no password to check
    await verifyPassword(b.password, null);
    throw wrong;
  }
  await issueSession(res, user.id, user.sessionVersion);
  res.json({ ok: true });
});
