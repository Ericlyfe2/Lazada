import type { RequestHandler } from "express";
import { can, type AdminPermission, type AdminRole } from "@lazaada/shared";
import { prisma } from "../db/prisma.js";
import { AppError, requireUser } from "../lib/errors.js";

/** Reads the acting account's staff role, or refuses. */
async function staffRole(req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1]): Promise<AdminRole | null> {
  const cached = res.locals["adminRole"] as AdminRole | null | undefined;
  if (cached !== undefined) return cached;
  const user = await prisma.user.findUnique({
    where: { id: requireUser(req) },
    select: { isAdmin: true, adminRole: true },
  });
  if (!user?.isAdmin) throw new AppError(403, "FORBIDDEN", "Admin access required");
  const role = (user.adminRole as AdminRole | null) ?? null;
  res.locals["adminRole"] = role;
  return role;
}

/** Gate for the whole /admin router: the account must be staff. */
export const requireAdmin: RequestHandler = async (req, res, next) => {
  await staffRole(req, res);
  next();
};

/**
 * Gate for one route. The role is read from the database on the request that needs it, so a role
 * change takes effect immediately and a token cannot carry stale access.
 */
export const requirePermission =
  (permission: AdminPermission): RequestHandler =>
  async (req, res, next) => {
    const role = await staffRole(req, res);
    if (!can(role, permission)) {
      throw new AppError(403, "FORBIDDEN_PERMISSION", "Your role cannot do this");
    }
    next();
  };
