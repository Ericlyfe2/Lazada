import type { RequestHandler } from "express";
import { prisma } from "../db/prisma.js";
import { AppError, requireUser } from "../lib/errors.js";

export const requireAdmin: RequestHandler = async (req, _res, next) => {
  const id = requireUser(req);
  const user = await prisma.user.findUnique({ where: { id }, select: { isAdmin: true } });
  if (!user?.isAdmin) throw new AppError(403, "FORBIDDEN", "Admin access required");
  next();
};
