import { createHmac, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { env, facebookConfigured } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { sendWelcomeEmail } from "../../lib/email.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { issueSession } from "./session.js";

/**
 * Facebook Login. Managed Better Auth (Neon Auth) does not offer Facebook as a provider, so the
 * authorization-code flow runs here: the API holds the app secret, validates the code and the
 * resulting Facebook user server-side, then sets the shop's own httpOnly session cookie.
 */
export const facebookRouter = Router();

const STATE_COOKIE = "lz_fb_state";
const STATE_PATH = "/api/v1/auth/facebook";
const CALLBACK_PATH = "/api/v1/auth/facebook/callback";

const graphBase = (): string => `${env.FACEBOOK_GRAPH_URL.replace(/\/+$/, "")}/${env.FACEBOOK_API_VERSION}`;

/** Only ever return inside this site; mirrors the client-side check. */
function safeNext(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  return value;
}

function webOrigin(): string {
  return (env.WEB_ORIGIN ?? env.CORS_ORIGIN.split(",")[0] ?? "").replace(/\/+$/, "");
}

function redirectUri(req: Request): string {
  if (env.FACEBOOK_REDIRECT_URI) return env.FACEBOOK_REDIRECT_URI;
  const proto = req.header("x-forwarded-proto")?.split(",")[0]?.trim() ?? req.protocol;
  const host = req.header("x-forwarded-host")?.split(",")[0]?.trim() ?? req.get("host") ?? "";
  return `${proto}://${host}${CALLBACK_PATH}`;
}

function backToLogin(res: Response, reason: string): void {
  res.redirect(303, `${webOrigin()}/login?oauth=${reason}`);
}

function splitName(name: string | undefined): { firstName: string | null; lastName: string | null } {
  const trimmed = name?.trim();
  if (!trimmed) return { firstName: null, lastName: null };
  const space = trimmed.indexOf(" ");
  return space === -1
    ? { firstName: trimmed, lastName: null }
    : { firstName: trimmed.slice(0, space), lastName: trimmed.slice(space + 1).trim() || null };
}

type GraphProfile = { id?: string; name?: string; email?: string };

async function readJson(url: URL): Promise<Record<string, unknown>> {
  const res = await fetch(url);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(`Facebook responded ${res.status}`);
  return body;
}

/** Starts the redirect. Returns a URL so the browser can navigate without showing API JSON on errors. */
facebookRouter.post("/auth/facebook/start", rateLimit(20, 60_000), (req: Request, res: Response) => {
  if (!facebookConfigured(env)) throw new AppError(503, "AUTH_NOT_CONFIGURED", "Facebook sign-in is not configured");
  const next = safeNext((req.body as { next?: unknown } | undefined)?.next);
  const state = randomBytes(16).toString("hex");

  res.cookie(STATE_COOKIE, { s: state, n: next }, {
    httpOnly: true,
    signed: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: STATE_PATH,
    maxAge: 10 * 60_000,
  });

  const url = new URL(`https://www.facebook.com/${env.FACEBOOK_API_VERSION}/dialog/oauth`);
  url.searchParams.set("client_id", env.FACEBOOK_APP_ID as string);
  url.searchParams.set("redirect_uri", redirectUri(req));
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "email,public_profile");
  res.json({ url: url.toString() });
});

/** Facebook redirects here. Everything below is verified server-to-server with the app secret. */
facebookRouter.get("/auth/facebook/callback", async (req: Request, res: Response) => {
  const saved = (req.signedCookies as Record<string, unknown> | undefined)?.[STATE_COOKIE] as { s?: unknown; n?: unknown } | undefined;
  res.clearCookie(STATE_COOKIE, { path: STATE_PATH });
  const next = safeNext(saved?.n);

  if (!facebookConfigured(env)) return backToLogin(res, "unavailable");
  if (typeof req.query.error === "string") return backToLogin(res, "cancelled");
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const code = typeof req.query.code === "string" ? req.query.code : "";
  // A missing or mismatched state cookie means the redirect did not start in this browser.
  if (!code || !state || typeof saved?.s !== "string" || saved.s !== state) return backToLogin(res, "failed");

  try {
    const tokenUrl = new URL(`${graphBase()}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", env.FACEBOOK_APP_ID as string);
    tokenUrl.searchParams.set("client_secret", env.FACEBOOK_APP_SECRET as string);
    tokenUrl.searchParams.set("redirect_uri", redirectUri(req));
    tokenUrl.searchParams.set("code", code);
    const tokenBody = await readJson(tokenUrl);
    const accessToken = typeof tokenBody["access_token"] === "string" ? tokenBody["access_token"] : "";
    if (!accessToken) return backToLogin(res, "failed");

    // Prove the token was issued to this app for a real Facebook user before trusting anything.
    const debugUrl = new URL(`${graphBase()}/debug_token`);
    debugUrl.searchParams.set("input_token", accessToken);
    debugUrl.searchParams.set("access_token", `${env.FACEBOOK_APP_ID}|${env.FACEBOOK_APP_SECRET}`);
    const debug = await readJson(debugUrl);
    const data = (debug["data"] ?? {}) as Record<string, unknown>;
    if (data["is_valid"] !== true || String(data["app_id"]) !== env.FACEBOOK_APP_ID) return backToLogin(res, "failed");

    const profileUrl = new URL(`${graphBase()}/me`);
    profileUrl.searchParams.set("fields", "id,name,email");
    profileUrl.searchParams.set("access_token", accessToken);
    profileUrl.searchParams.set("appsecret_proof", createHmac("sha256", env.FACEBOOK_APP_SECRET as string).update(accessToken).digest("hex"));
    const profile = (await readJson(profileUrl)) as GraphProfile;

    const facebookId = typeof profile.id === "string" ? profile.id : "";
    const email = typeof profile.email === "string" ? profile.email.trim().toLowerCase() : "";
    if (!facebookId || String(data["user_id"] ?? "") !== facebookId) return backToLogin(res, "failed");
    if (!email) return backToLogin(res, "email");

    const names = splitName(profile.name);
    const linked = await prisma.user.findUnique({ where: { facebookId } });
    let created = false;
    let user = linked;
    if (!user) {
      const sameEmail = await prisma.user.findUnique({ where: { email } });
      // Email verification is off, so a password account's address is unproven: whoever registered it
      // must not end up sharing an account with the address's real owner.
      if (sameEmail?.authId) return backToLogin(res, "failed");
      if (sameEmail) {
        // The address came from Facebook over a secret-authenticated channel, so linking is safe.
        user = await prisma.user.update({
          where: { id: sameEmail.id },
          data: {
            facebookId,
            firstName: sameEmail.firstName ?? names.firstName,
            lastName: sameEmail.lastName ?? names.lastName,
          },
        });
      } else {
        try {
          user = await prisma.user.create({ data: { facebookId, email, ...names } });
          created = true;
        } catch {
          // Two callbacks at once, or a Neon account was created in between.
          user = await prisma.user.findFirst({ where: { OR: [{ facebookId }, { email }] } });
          if (user?.authId && user.facebookId !== facebookId) user = null;
          if (user && !user.facebookId) user = await prisma.user.update({ where: { id: user.id }, data: { facebookId } });
        }
      }
    }
    if (!user) return backToLogin(res, "failed");
    // A suspended, disabled or deleted account does not get a session.
    if (user.deletedAt || user.status !== "ACTIVE") return backToLogin(res, "failed");

    await issueSession(res, user.id, user.sessionVersion);
    if (created) void sendWelcomeEmail(user.email, [user.firstName, user.lastName].filter(Boolean).join(" ") || null);
    const suffix = next ? `?next=${encodeURIComponent(next)}` : "";
    return res.redirect(303, `${webOrigin()}/auth/callback${suffix}`);
  } catch {
    // Never surface Facebook's error text (it can carry token material) to the browser.
    return backToLogin(res, "failed");
  }
});
