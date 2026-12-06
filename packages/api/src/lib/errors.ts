import type { Request } from "express";
import { z } from "zod";

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError(400, "VALIDATION_ERROR", "Invalid request", r.error.flatten());
  return r.data;
}

export function param(req: Request, name: string): string {
  const v = req.params[name];
  if (typeof v !== "string" || v.length === 0) throw new AppError(400, "VALIDATION_ERROR", `Missing ${name}`);
  return v;
}

export function requireUser(req: Request): string {
  if (!req.userId) throw new AppError(401, "UNAUTHENTICATED", "Sign in required");
  return req.userId;
}
