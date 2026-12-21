import { randomBytes, createHash } from "node:crypto";
import { Router } from "express";
import type { Prisma } from "@prisma/client";
import {
  adminUserDeleteSchema,
  adminUserProfilePatchSchema,
  adminUserRolePatchSchema,
  adminUserStatusPatchSchema,
  adminUsersQuerySchema,
  adminPasswordResetSchema,
  isPlaceholderEmail,
  normalizePhone,
  type AdminRole,
  type AdminUser,
  type AdminUserDetail,
  type AdminUserStats,
  type AdminActivityEntry,
  type LoginSummary,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { deviceLabel } from "../../lib/clientContext.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { requirePermission } from "../../middleware/admin.js";
import { sendPasswordResetEmail } from "../../lib/email.js";
import { walletSummary } from "../members/wallet.js";

export const userManagementRouter = Router();

const RESET_TTL_MS = 30 * 60 * 1000;
const userSelect = {
  id: true, email: true, firstName: true, lastName: true, phone: true, phoneKey: true,
  isAdmin: true, adminRole: true, status: true, deletedAt: true, createdAt: true, lastLoginAt: true,
  authId: true, facebookId: true, passwordHash: true, locale: true, displayCurrency: true,
  statusReason: true, statusUpdatedAt: true, statusUpdatedBy: true, mustChangePassword: true,
  passwordChangedAt: true, sessionVersion: true,
  username: true, walletCode: true, canDeposit: true, canWithdraw: true,
  shop: { select: { name: true } },
  _count: { select: { orders: true } },
} satisfies Prisma.UserSelect;
type Row = Prisma.UserGetPayload<{ select: typeof userSelect }>;

function authProvider(u: Row): AdminUser["authProvider"] {
  if (u.facebookId) return "facebook";
  if (u.phoneKey && isPlaceholderEmail(u.email)) return "phone";
  if (u.authId || (!isPlaceholderEmail(u.email) && !u.phoneKey)) return "email";
  return "unknown";
}

/** The name staff see for an account: the one chosen for it, else the email's local part, else the number. */
function usernameOf(u: Row): string {
  if (u.username) return u.username;
  if (!isPlaceholderEmail(u.email)) return u.email.split("@")[0] || u.id.slice(0, 8);
  return u.phone ?? u.id.slice(0, 8);
}

function toAdminUser(u: Row): AdminUser {
  return {
    id: u.id,
    username: usernameOf(u),
    email: isPlaceholderEmail(u.email) ? "" : u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    phone: u.phone,
    isAdmin: u.isAdmin,
    adminRole: (u.adminRole as AdminRole | null) ?? null,
    status: u.status,
    deletedAt: u.deletedAt?.toISOString() ?? null,
    shop: u.shop?.name ?? null,
    orders: u._count.orders,
    createdAt: u.createdAt.toISOString(),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    authProvider: authProvider(u),
  };
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

async function latestReset(userId: string) {
  return prisma.passwordResetToken.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } });
}

async function securityActivity(userId: string): Promise<AdminActivityEntry[]> {
  const rows = await prisma.adminAction.findMany({
    where: { OR: [{ entityId: userId, entityType: "users" }, { action: { contains: userId } }] },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const admins = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId) } }, select: { id: true, email: true } });
  return rows.map((r) => ({
    id: r.id,
    admin: admins.find((a) => a.id === r.actorId)?.email ?? r.actorId,
    role: r.actorRole,
    action: r.action,
    changes: r.changes,
    before: r.before,
    status: r.status,
    at: r.createdAt.toISOString(),
  }));
}

/** The account's most recent sign-ins, newest first, for the security view. */
async function recentLogins(id: string): Promise<LoginSummary[]> {
  const rows = await prisma.loginEvent.findMany({ where: { userId: id }, orderBy: { at: "desc" }, take: 10 });
  return rows.map((r) => ({
    at: r.at.toISOString(),
    ip: r.ip,
    device: deviceLabel(r.userAgent),
    location: r.city && r.country ? `${r.city}, ${r.country}` : r.country ?? null,
  }));
}

async function loadDetail(id: string): Promise<AdminUserDetail> {
  const u = await prisma.user.findUnique({ where: { id }, select: userSelect });
  if (!u) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  const [reset, recent, logins, wallet, pendingRequests] = await Promise.all([
    latestReset(id), securityActivity(id), recentLogins(id), walletSummary(id),
    Promise.all([prisma.walletRequest.count({ where: { userId: id, status: "PENDING" } }), prisma.walletDeposit.count({ where: { userId: id, status: "REVIEW" } })]).then(([asked, review]) => asked + review),
  ]);
  const now = Date.now();
  const active = reset && !reset.usedAt && !reset.invalidatedAt && reset.expiresAt.getTime() > now;
  return {
    ...toAdminUser(u),
    walletCode: u.walletCode,
    canDeposit: u.canDeposit,
    canWithdraw: u.canWithdraw,
    wallet,
    pendingRequests,
    locale: u.locale,
    displayCurrency: u.displayCurrency,
    statusReason: u.statusReason,
    statusUpdatedAt: u.statusUpdatedAt?.toISOString() ?? null,
    statusUpdatedBy: u.statusUpdatedBy,
    mustChangePassword: u.mustChangePassword,
    passwordChangedAt: u.passwordChangedAt?.toISOString() ?? null,
    sessionVersion: u.sessionVersion,
    hasPassword: Boolean(u.passwordHash),
    hasGoogleAuth: Boolean(u.authId),
    hasFacebookAuth: Boolean(u.facebookId),
    hasPhoneAuth: Boolean(u.phoneKey),
    emailVerifiedHint: u.authId ? "verified_or_sso" : u.phoneKey && isPlaceholderEmail(u.email) ? "phone_only" : "unknown",
    reset: {
      lastRequestedAt: reset?.createdAt.toISOString() ?? null,
      lastRequestedBy: reset?.requestedBy ?? null,
      lastDeliveryStatus: reset?.deliveryStatus ?? null,
      lastUsedAt: reset?.usedAt?.toISOString() ?? null,
      hasActiveToken: Boolean(active),
      activeTokenExpiresAt: active ? reset!.expiresAt.toISOString() : null,
    },
    recentSecurityActions: recent,
    recentLogins: logins,
  };
}

userManagementRouter.get("/user-stats", requirePermission("customers:view"), async (_req, res) => {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [total, active, suspended, disabled, deleted, admins, newThisWeek] = await Promise.all([
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { deletedAt: null, status: "ACTIVE" } }),
    prisma.user.count({ where: { deletedAt: null, status: "SUSPENDED" } }),
    prisma.user.count({ where: { deletedAt: null, status: "DISABLED" } }),
    prisma.user.count({ where: { deletedAt: { not: null } } }),
    prisma.user.count({ where: { deletedAt: null, isAdmin: true } }),
    prisma.user.count({ where: { deletedAt: null, createdAt: { gte: since } } }),
  ]);
  const body: AdminUserStats = { total, active, suspended, disabled, deleted, admins, newThisWeek };
  res.json(body);
});
userManagementRouter.get("/users", requirePermission("customers:view"), async (req, res) => {
  const q = parse(adminUsersQuerySchema, req.query);
  const where: Prisma.UserWhereInput = {
    ...(q.deleted === "active" ? { deletedAt: null } : q.deleted === "deleted" ? { deletedAt: { not: null } } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.role ? { adminRole: q.role } : {}),
    ...(q.isAdmin ? { isAdmin: q.isAdmin === "true" } : {}),
    ...(q.q
      ? {
          OR: [
            { email: { contains: q.q, mode: "insensitive" } },
            { firstName: { contains: q.q, mode: "insensitive" } },
            { lastName: { contains: q.q, mode: "insensitive" } },
            { phone: { contains: q.q, mode: "insensitive" } },
            { username: { contains: q.q, mode: "insensitive" } },
            { walletCode: { contains: q.q, mode: "insensitive" } },
            { id: { contains: q.q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const orderBy: Prisma.UserOrderByWithRelationInput[] =
    q.sort === "oldest" ? [{ createdAt: "asc" }] :
    q.sort === "email" ? [{ email: "asc" }] :
    q.sort === "last_login" ? [{ lastLoginAt: "desc" }] :
    q.sort === "orders" ? [{ orders: { _count: "desc" } }] :
    [{ createdAt: "desc" }];
  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({ where, orderBy: [...orderBy, { id: "asc" }], skip: (q.page - 1) * q.take, take: q.take, select: userSelect }),
  ]);
  res.json({ items: rows.map(toAdminUser), total, page: q.page, take: q.take });
});

userManagementRouter.get("/users/:id", requirePermission("customers:view"), async (req, res) => {
  res.json(await loadDetail(param(req, "id")));
});

userManagementRouter.patch("/users/:id/profile", requirePermission("customers:manage"), async (req, res) => {
  const b = parse(adminUserProfilePatchSchema, req.body);
  const id = param(req, "id");
  const data: Prisma.UserUpdateInput = {};
  if (b.firstName !== undefined) data.firstName = b.firstName.trim() || null;
  if (b.lastName !== undefined) data.lastName = b.lastName.trim() || null;
  if (b.locale !== undefined) data.locale = b.locale.trim();
  if (b.username !== undefined) data.username = b.username || null;
  if (b.phone !== undefined) {
    const raw = b.phone.trim();
    const current = await prisma.user.findUnique({ where: { id }, select: { email: true, phone: true, phoneKey: true } });
    if (!current) throw new AppError(404, "USER_NOT_FOUND", "User not found");
    // Saving the form unchanged must not alter how the account signs in.
    if (raw !== (current.phone ?? "")) {
      const signsInByPhone = Boolean(current.phoneKey) && isPlaceholderEmail(current.email);
      const ghana = /^(?:\+?233|0)([235]\d{8})$/.exec(raw.replace(/[\s()-]/g, ""));
      if (!raw) {
        if (signsInByPhone) throw new AppError(409, "PHONE_REQUIRED", "This account signs in with its mobile number, so it cannot be removed.");
        data.phone = null; data.phoneKey = null;
      } else {
        const r = normalizePhone(raw);
        if (r.ok) { data.phone = r.key; data.phoneKey = r.key; }
        else if (ghana && !signsInByPhone) { data.phone = `+233${ghana[1]}`; data.phoneKey = null; } // a contact number only
        else throw new AppError(400, "VALIDATION_ERROR", signsInByPhone ? r.message : "Enter a US number, or a Ghana number like 024 123 4567.");
      }
    }
  }
  try {
    await prisma.user.update({ where: { id }, data });
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2025") throw new AppError(404, "USER_NOT_FOUND", "User not found");
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") {
      const field = String((e as { meta?: { target?: unknown } }).meta?.target ?? "");
      if (field.includes("username")) throw new AppError(409, "USERNAME_TAKEN", "That username belongs to another account.");
      throw new AppError(409, "PHONE_TAKEN", "That mobile number belongs to another account.");
    }
    throw e;
  }
  res.json(await loadDetail(id));
});

userManagementRouter.patch("/users/:id/status", requirePermission("customers:manage"), async (req, res) => {
  const b = parse(adminUserStatusPatchSchema, req.body);
  const id = param(req, "id");
  if (id === requireUser(req) && b.status !== "ACTIVE") throw new AppError(409, "OWN_ACCOUNT", "You cannot disable your own account.");
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, status: true, deletedAt: true } });
  if (!target || target.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  await prisma.user.update({
    where: { id },
    data: {
      status: b.status,
      statusReason: b.reason?.trim() || null,
      statusUpdatedAt: new Date(),
      statusUpdatedBy: requireUser(req),
      ...(b.status !== "ACTIVE" ? { sessionVersion: { increment: 1 } } : {}),
    },
  });
  res.json(await loadDetail(id));
});

userManagementRouter.post("/users/:id/revoke-sessions", requirePermission("customers:manage"), async (req, res) => {
  const id = param(req, "id");
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
  if (!target || target.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  await prisma.user.update({ where: { id }, data: { sessionVersion: { increment: 1 } } });
  res.json(await loadDetail(id));
});

userManagementRouter.post("/users/:id/force-password-change", requirePermission("customers:manage"), async (req, res) => {
  const id = param(req, "id");
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, deletedAt: true, passwordHash: true } });
  if (!target || target.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  if (!target.passwordHash) throw new AppError(409, "NO_LOCAL_PASSWORD", "This account does not use a local password. Use password reset/recovery instead.");
  await prisma.user.update({ where: { id }, data: { mustChangePassword: true, sessionVersion: { increment: 1 } } });
  res.json(await loadDetail(id));
});

userManagementRouter.delete("/users/:id", requirePermission("customers:manage"), async (req, res) => {
  const b = parse(adminUserDeleteSchema, req.body);
  const id = param(req, "id");
  if (id === requireUser(req)) throw new AppError(409, "OWN_ACCOUNT", "You cannot delete your own account.");
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
  if (!target) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  if (!target.deletedAt) {
    await prisma.user.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        deletedBy: requireUser(req),
        status: "DISABLED",
        statusReason: b.reason?.trim() || "Deleted by admin",
        statusUpdatedAt: new Date(),
        statusUpdatedBy: requireUser(req),
        sessionVersion: { increment: 1 },
      },
    });
  }
  res.json(await loadDetail(id));
});

userManagementRouter.post("/users/:id/restore", requirePermission("customers:manage"), async (req, res) => {
  const id = param(req, "id");
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
  if (!target) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  if (target.deletedAt) {
    await prisma.user.update({
      where: { id },
      data: { deletedAt: null, deletedBy: null, status: "ACTIVE", statusReason: null, statusUpdatedAt: new Date(), statusUpdatedBy: requireUser(req) },
    });
  }
  res.json(await loadDetail(id));
});

userManagementRouter.post("/users/:id/password-reset", requirePermission("customers:manage"), rateLimit(10, 60_000), async (req, res) => {
  parse(adminPasswordResetSchema, req.body);
  const id = param(req, "id");
  const actorId = requireUser(req);
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, email: true, deletedAt: true, status: true } });
  if (!target || target.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  if (isPlaceholderEmail(target.email) || !/^\S+@\S+\.\S+$/.test(target.email)) {
    throw new AppError(409, "NO_EMAIL", "This account has no verified email address. Password reset link cannot be sent.");
  }
  // This token flow sets a local password hash in our DB. Neon/provider-managed accounts
  // (SSO/email auth without local password) must use the provider reset flow.
  const full = await prisma.user.findUnique({ where: { id }, select: { passwordHash: true, authId: true, phoneKey: true } });
  if (!full) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  if (!full.passwordHash && full.authId && !full.phoneKey) {
    // The identity provider holds this password, so it is the provider that must send the reset.
    await requestProviderReset(target.email);
    res.json({ ok: true, deliveryStatus: "PROVIDER_EMAIL_SENT", expiresAt: null, user: await loadDetail(id) });
    return;
  }
  if (!env.APP_ORIGIN) throw new AppError(503, "APP_ORIGIN_MISSING", "APP_ORIGIN is not configured; cannot generate a reset link.");

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + RESET_TTL_MS);

  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { userId: id, usedAt: null, invalidatedAt: null },
      data: { invalidatedAt: new Date() },
    });
    await tx.passwordResetToken.create({
      data: { userId: id, tokenHash, expiresAt, requestedBy: actorId, deliveryStatus: "PENDING" },
    });
  });

  const link = `${env.APP_ORIGIN.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(rawToken)}`;
  try {
    await sendPasswordResetEmail(target.email, link, expiresAt);
    await prisma.passwordResetToken.updateMany({ where: { tokenHash }, data: { deliveryStatus: "SENT", deliveryError: null } });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Email delivery failed";
    await prisma.passwordResetToken.updateMany({ where: { tokenHash }, data: { deliveryStatus: "FAILED", deliveryError: message.slice(0, 300) } });
    throw new AppError(502, "EMAIL_NOT_SENT", "Could not send the reset email. Check email configuration.");
  }
  res.json({ ok: true, deliveryStatus: "SENT", expiresAt: expiresAt.toISOString(), user: await loadDetail(id) });
});

/** Asks Neon Auth to email its own reset code, as the sign-in page's "Forgot password" does. No secret passes through us. */
async function requestProviderReset(email: string): Promise<void> {
  if (!env.NEON_AUTH_BASE_URL || !env.APP_ORIGIN) {
    throw new AppError(409, "PROVIDER_MANAGED_PASSWORD", "This account uses provider-managed sign-in. Ask the customer to use \"Forgot password\" on the sign-in page.");
  }
  const ok = await fetch(`${env.NEON_AUTH_BASE_URL.replace(/\/$/, "")}/email-otp/request-password-reset`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(env.APP_ORIGIN).origin },
    body: JSON.stringify({ email }),
    signal: AbortSignal.timeout(10_000),
  }).then((r) => r.ok, () => false);
  if (!ok) throw new AppError(502, "EMAIL_NOT_SENT", "The sign-in provider did not accept the request. Ask the customer to use \"Forgot password\".");
}

/** Validates a raw token (from email link). Does not consume it. */
export async function getPasswordResetTokenState(rawToken: string) {
  const tokenHash = hashToken(rawToken);
  const token = await prisma.passwordResetToken.findUnique({ where: { tokenHash }, select: { expiresAt: true, usedAt: true, invalidatedAt: true, userId: true } });
  if (!token || token.usedAt || token.invalidatedAt || token.expiresAt <= new Date()) return { valid: false as const };
  const user = await prisma.user.findUnique({ where: { id: token.userId }, select: { id: true, deletedAt: true, status: true, passwordHash: true } });
  if (!user || user.deletedAt || user.status !== "ACTIVE") return { valid: false as const };
  return { valid: true as const, expiresAt: token.expiresAt.toISOString(), hasLocalPassword: Boolean(user.passwordHash) };
}

/** Consumes a valid token and sets a new local password (phone-auth/local accounts). */
export async function consumePasswordResetToken(rawToken: string, newPasswordHash: string) {
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const token = await tx.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!token || token.usedAt || token.invalidatedAt || token.expiresAt <= now) {
      throw new AppError(400, "RESET_INVALID", "This reset link is invalid or has expired.");
    }
    const user = await tx.user.findUnique({ where: { id: token.userId }, select: { id: true, deletedAt: true, status: true, passwordHash: true, phoneKey: true, authId: true } });
    if (!user || user.deletedAt || user.status !== "ACTIVE") {
      throw new AppError(400, "RESET_INVALID", "This reset link is invalid or has expired.");
    }
    // Neon/provider-managed accounts (email SSO authId, no local password/phone key) are not reset by this local-password flow.
    if (!user.passwordHash && user.authId && !user.phoneKey) {
      throw new AppError(409, "PROVIDER_MANAGED_PASSWORD", "This account uses provider-managed sign-in. Reset it through the normal sign-in provider.");
    }
    await tx.passwordResetToken.update({ where: { tokenHash }, data: { usedAt: now } });
    await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } });
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash: newPasswordHash, passwordChangedAt: now, mustChangePassword: false, sessionVersion: { increment: 1 } },
    });
    return { userId: user.id };
  });
}
userManagementRouter.patch("/users/:id/role", requirePermission("admins:manage"), async (req, res) => {
  const b = parse(adminUserRolePatchSchema, req.body);
  const id = param(req, "id");
  if (id === requireUser(req)) throw new AppError(409, "OWN_ROLE", "You cannot change your own role");
  const target = await prisma.user.findUnique({ where: { id }, select: { isAdmin: true, adminRole: true, deletedAt: true } });
  if (!target || target.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  const isAdmin = b.isAdmin ?? target.isAdmin;
  const role = b.role !== undefined ? b.role : isAdmin ? target.adminRole : null;
  if (isAdmin && !role) throw new AppError(400, "VALIDATION_ERROR", "Choose a role for an admin");
  if (!isAdmin && role) throw new AppError(400, "VALIDATION_ERROR", "Turn admin access off instead of keeping a role");
  await prisma.user.update({ where: { id }, data: { isAdmin, adminRole: isAdmin ? role : null } });
  res.json(await loadDetail(id));
});

// Back-compat for existing clients/tests.
userManagementRouter.patch("/users/:id", requirePermission("admins:manage"), async (req, res) => {
  const b = parse(adminUserRolePatchSchema, req.body);
  const id = param(req, "id");
  if (id === requireUser(req)) throw new AppError(409, "OWN_ROLE", "You cannot change your own role");
  const target = await prisma.user.findUnique({ where: { id }, select: { isAdmin: true, adminRole: true, deletedAt: true } });
  if (!target || target.deletedAt) throw new AppError(404, "USER_NOT_FOUND", "User not found");
  const isAdmin = b.isAdmin ?? target.isAdmin;
  const role = b.role !== undefined ? b.role : isAdmin ? target.adminRole : null;
  if (isAdmin && !role) throw new AppError(400, "VALIDATION_ERROR", "Choose a role for an admin");
  if (!isAdmin && role) throw new AppError(400, "VALIDATION_ERROR", "Turn admin access off instead of keeping a role");
  await prisma.user.update({ where: { id }, data: { isAdmin, adminRole: isAdmin ? role : null } });
  res.json(await loadDetail(id));
});
