import type { RequestHandler } from "express";
import { prisma } from "../db/prisma.js";
import { requireUser } from "../lib/errors.js";

/** Logs every admin change. The row is written first, so nothing can change without one. */
export const auditAdmin: RequestHandler = async (req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const { id } = await prisma.adminAction.create({
    data: { actorId: requireUser(req), action: `${req.method} ${req.path}`, ...(req.body ? { changes: req.body } : {}) },
  });
  res.on("finish", () => {
    void prisma.adminAction.update({ where: { id }, data: { status: res.statusCode } }).catch((err: unknown) => console.error("audit outcome not saved", err));
  });
  next();
};
