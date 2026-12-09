import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";

const SECRET_KEYS = /key|secret|token|password|authorization|credential/i;

/** Redacts anything that looks like a secret before it reaches the integration log. */
export function redact(v: unknown, depth = 0): unknown {
  if (depth > 4 || v === null || v === undefined) return v ?? null;
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redact(x, depth + 1));
  if (typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SECRET_KEYS.test(k) ? "[redacted]" : redact(x, depth + 1)]));
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  return v;
}

export async function logEvent(e: { level: "INFO" | "WARN" | "ERROR"; kind: string; message: string; supplierId?: string | null; jobId?: string | null; supplierProductId?: string | null; data?: unknown }): Promise<void> {
  try {
    await prisma.supplierSyncEvent.create({
      data: { level: e.level, kind: e.kind, message: e.message.slice(0, 500), supplierId: e.supplierId ?? null, jobId: e.jobId ?? null, supplierProductId: e.supplierProductId ?? null, ...(e.data === undefined ? {} : { data: redact(e.data) as Prisma.InputJsonValue }) },
    });
  } catch (err) {
    console.warn("[sourcing] could not write event:", err instanceof Error ? err.message : err);
  }
}
