import type { Prisma, Supplier, SupplierConnection, SupplierVerification } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { credentialsEnabled, decryptCredentials, encryptCredentials, maskSecret } from "./crypto.js";
import { logEvent } from "./events.js";
import { applyPricingAndStock } from "./importer.js";
import { integrationInfo } from "./registry.js";
import { getSettings } from "./settings.js";

/** What a browser may see of a supplier. Secrets never appear: only whether credentials exist and a masked hint. */
export function supplierView(s: Supplier) {
  const info = integrationInfo(s.integration);
  const { credentialsEnc, credentialsHint, settings, ...rest } = s;
  return {
    ...rest,
    settings: pickSettings(settings),
    hasCredentials: !!credentialsEnc,
    credentialsHint: credentialsHint ?? null,
    credentialFields: info.credentialFields,
    integrationLabel: info.label,
    integrationStatus: info.status,
    capabilities: info.capabilities,
    integrationNote: info.note,
  };
}

const SETTING_KEYS = ["currency", "fromCountry", "autoSync", "rule", "discoverIntervalHours", "stockIntervalHours", "orderSyncIntervalHours", "inStockUnits"] as const;
export function pickSettings(raw: unknown): Record<string, unknown> {
  const o = (raw ?? {}) as Record<string, unknown>;
  return Object.fromEntries(SETTING_KEYS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
}

export interface SupplierInput {
  name: string; businessName?: string | undefined; kind: "DOMESTIC" | "GHANAIAN" | "INTERNATIONAL"; country: string; city?: string | undefined; address?: string | undefined; category?: string | undefined;
  contactName?: string | undefined; email?: string | undefined; phone?: string | undefined; website?: string | undefined; integration: Supplier["integration"]; endpointUrl?: string | undefined;
  authType?: string | undefined; currencies?: string[] | undefined; destinations?: string[] | undefined; agreementStatus?: string | undefined; notes?: string | undefined;
}

export async function createSupplier(input: SupplierInput): Promise<Supplier> {
  const dup = await prisma.supplier.findFirst({ where: { name: { equals: input.name, mode: "insensitive" } }, select: { id: true } });
  if (dup) throw new AppError(409, "SUPPLIER_EXISTS", "A supplier with that name already exists");
  const info = integrationInfo(input.integration);
  const s = await prisma.supplier.create({
    data: {
      name: input.name, businessName: input.businessName ?? null, kind: input.kind, country: input.country, city: input.city ?? null, address: input.address ?? null, category: input.category ?? null,
      contactName: input.contactName ?? null, email: input.email ?? null, phone: input.phone ?? null, website: input.website ?? null, integration: input.integration, endpointUrl: input.endpointUrl ?? null,
      authType: input.authType ?? null, currencies: input.currencies ?? [], destinations: input.destinations?.length ? input.destinations : ["GH"], agreementStatus: input.agreementStatus ?? null, notes: input.notes ?? null,
      connection: input.integration === "MANUAL" ? "CONNECTED" : info.status === "AWAITING_VERIFICATION" ? "AWAITING_CREDENTIALS" : "DRAFT",
      verification: "UNVERIFIED", autoPublish: false, autoFulfil: false,
    },
  });
  await logEvent({ level: "INFO", kind: "SUPPLIER_CREATED", message: `Supplier ${s.name} registered (${info.label}, unverified)`, supplierId: s.id });
  return s;
}

export async function updateSupplier(id: string, patch: { [K in keyof SupplierInput]?: SupplierInput[K] | undefined } & { autoPublish?: boolean | undefined; autoFulfil?: boolean | undefined; settings?: Record<string, unknown> | undefined }): Promise<Supplier> {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  if (patch.autoPublish === true && s.verification !== "VERIFIED") throw new AppError(409, "NOT_VERIFIED", "Only a verified supplier can publish automatically. Verify the supplier first.");
  if (patch.autoFulfil === true) {
    if (s.verification !== "VERIFIED") throw new AppError(409, "NOT_VERIFIED", "Only a verified supplier can be fulfilled automatically");
    if (!integrationInfo(s.integration).capabilities.placeOrder) throw new AppError(409, "NOT_SUPPORTED", "This integration has no verified order-placement API. Orders are placed by hand.");
    if (s.connection !== "CONNECTED") throw new AppError(409, "NOT_CONNECTED", "Connect and test the supplier before turning on automatic fulfilment");
  }
  const { settings, ...rest } = patch;
  const data: Prisma.SupplierUpdateInput = {};
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) (data as Record<string, unknown>)[k] = v;
  if (settings) {
    // null clears an override, so the supplier goes back to the global value
    const merged: Record<string, unknown> = { ...((s.settings ?? {}) as object), ...pickSettings(settings) };
    for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
    data.settings = merged as Prisma.InputJsonValue;
  }
  return prisma.supplier.update({ where: { id }, data });
}

export async function saveCredentials(id: string, fields: Record<string, string>): Promise<Supplier> {
  if (!credentialsEnabled()) throw new AppError(503, "CREDENTIAL_KEY_MISSING", "SUPPLIER_CREDENTIAL_KEY is not configured on the server, so credentials cannot be stored safely");
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const allowed = integrationInfo(s.integration).credentialFields;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!allowed.includes(k)) throw new AppError(400, "UNKNOWN_CREDENTIAL_FIELD", `${k} is not a credential for this integration`);
    if (v.trim()) clean[k] = v.trim();
  }
  if (Object.keys(clean).length === 0) throw new AppError(400, "NO_CREDENTIALS", "Enter at least one credential");
  const merged = { ...decryptCredentials(s.credentialsEnc), ...clean };
  const hint = Object.entries(merged).map(([k, v]) => `${k} ${maskSecret(v)}`).join(", ");
  const row = await prisma.supplier.update({ where: { id }, data: { credentialsEnc: encryptCredentials(merged), credentialsHint: hint, connection: s.connection === "DISCONNECTED" ? "DISCONNECTED" : "DRAFT", lastHealthOk: null } });
  await logEvent({ level: "INFO", kind: "CREDENTIALS_SAVED", message: `Credentials saved for ${s.name} (${Object.keys(clean).join(", ")})`, supplierId: id });
  return row;
}

export async function clearCredentials(id: string): Promise<Supplier> {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const row = await prisma.supplier.update({ where: { id }, data: { credentialsEnc: null, credentialsHint: null, connection: "AWAITING_CREDENTIALS", autoFulfil: false, lastHealthOk: null } });
  await logEvent({ level: "INFO", kind: "CREDENTIALS_REMOVED", message: `Credentials removed for ${s.name}`, supplierId: id });
  return row;
}

/** Re-prices every imported product of a supplier (bounded), used after a suspension, pause or rule change. */
export async function refreshSupplierProducts(supplierId: string, limit = 300): Promise<number> {
  const settings = await getSettings();
  const rows = await prisma.supplierProduct.findMany({ where: { supplierId, productId: { not: null } }, select: { id: true }, take: limit });
  for (const r of rows) await applyPricingAndStock(r.id, { settings });
  return rows.length;
}

export async function setVerification(id: string, state: SupplierVerification, note?: string): Promise<Supplier> {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const row = await prisma.supplier.update({ where: { id }, data: { verification: state, ...(state !== "VERIFIED" ? { autoPublish: false, autoFulfil: false } : {}) } });
  await logEvent({ level: state === "SUSPENDED" ? "WARN" : "INFO", kind: "VERIFICATION", message: `${s.name} is now ${state.toLowerCase()}${note ? `: ${note.slice(0, 200)}` : ""}`, supplierId: id });
  if (state === "SUSPENDED") await refreshSupplierProducts(id);
  return row;
}

export async function setPaused(id: string, paused: boolean): Promise<Supplier> {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const row = await prisma.supplier.update({ where: { id }, data: { paused } });
  await logEvent({ level: paused ? "WARN" : "INFO", kind: paused ? "PAUSED" : "RESUMED", message: `${s.name} ${paused ? "paused: its products show as sold out and no sync runs" : "resumed"}`, supplierId: id });
  if (paused) await refreshSupplierProducts(id);
  return row;
}

export async function disconnect(id: string): Promise<Supplier> {
  const s = await prisma.supplier.findUnique({ where: { id } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  await prisma.supplierSyncJob.updateMany({ where: { supplierId: id, status: "QUEUED" }, data: { status: "CANCELLED", finishedAt: new Date(), cancelRequested: true } });
  await prisma.supplierSyncJob.updateMany({ where: { supplierId: id, status: "RUNNING" }, data: { cancelRequested: true } });
  const row = await prisma.supplier.update({ where: { id }, data: { connection: "DISCONNECTED" satisfies SupplierConnection, autoFulfil: false, autoPublish: false } });
  await logEvent({ level: "WARN", kind: "DISCONNECTED", message: `${s.name} disconnected; queued jobs cancelled`, supplierId: id });
  await refreshSupplierProducts(id);
  return row;
}

export interface Performance {
  supplierId: string; supplier: string; products: number; published: number; failedImports: number; jobsLast30: number; jobsFailedLast30: number;
  stockFresh: number; stockTotal: number; orders: number; delivered: number; problem: number; avgDispatchHours: number | null;
  /** Share of finished orders that were delivered. Null until there are at least 5 finished orders: no score from thin data. */
  reliabilityPct: number | null;
}

export async function performance(supplierId?: string, now = new Date()): Promise<Performance[]> {
  const settings = await getSettings();
  const suppliers = await prisma.supplier.findMany({ where: supplierId ? { id: supplierId } : {}, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const fresh = new Date(now.getTime() - settings.stockFreshHours * 3_600_000);
  const out: Performance[] = [];
  for (const s of suppliers) {
    const [products, published, failedImports, jobs, jobsFailed, stockTotal, stockFresh, orders] = await Promise.all([
      prisma.supplierProduct.count({ where: { supplierId: s.id } }),
      prisma.supplierProduct.count({ where: { supplierId: s.id, status: "PUBLISHED" } }),
      prisma.supplierProduct.count({ where: { supplierId: s.id, status: "IMPORT_FAILED" } }),
      prisma.supplierSyncJob.count({ where: { supplierId: s.id, createdAt: { gte: since }, kind: { not: "HEALTH_CHECK" } } }),
      prisma.supplierSyncJob.count({ where: { supplierId: s.id, createdAt: { gte: since }, status: "FAILED", kind: { not: "HEALTH_CHECK" } } }),
      prisma.supplierVariant.count({ where: { supplierProduct: { supplierId: s.id, productId: { not: null } } } }),
      prisma.supplierVariant.count({ where: { supplierProduct: { supplierId: s.id, productId: { not: null } }, stockAt: { gte: fresh } } }),
      prisma.supplierOrder.findMany({ where: { supplierId: s.id }, select: { status: true, submittedAt: true, shippedAt: true } }),
    ]);
    const delivered = orders.filter((o) => o.status === "DELIVERED").length;
    const problem = orders.filter((o) => ["REJECTED", "FAILED", "CANCELLED"].includes(o.status)).length;
    const dispatch = orders.filter((o) => o.submittedAt && o.shippedAt).map((o) => (o.shippedAt!.getTime() - o.submittedAt!.getTime()) / 3_600_000);
    const finished = delivered + problem;
    out.push({
      supplierId: s.id, supplier: s.name, products, published, failedImports, jobsLast30: jobs, jobsFailedLast30: jobsFailed, stockFresh, stockTotal, orders: orders.length, delivered, problem,
      avgDispatchHours: dispatch.length ? Math.round(dispatch.reduce((a, b) => a + b, 0) / dispatch.length) : null, reliabilityPct: finished >= 5 ? Math.round((delivered / finished) * 100) : null,
    });
  }
  return out;
}
