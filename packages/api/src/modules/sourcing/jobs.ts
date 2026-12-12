import type { Prisma, Supplier, SupplierSyncJob, SyncJobKind } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { buildContext } from "./context.js";
import { logEvent } from "./events.js";
import { applyPricingAndStock, importProduct, ingestProduct, type ImportResult } from "./importer.js";
import { getAdapter } from "./registry.js";
import { mirrorProductImages, requestImageMirror } from "./mirror.js";
import { syncSupplierOrder } from "./orders.js";
import { getSettings, supplierInterval, type SourcingSettings } from "./settings.js";
import { storageConfigured } from "../uploads/storage.js";
import type { SupplierAdapter } from "./types.js";

/**
 * The job system. Vercel has no long-running worker, so jobs live in a table and are worked in short, bounded steps:
 * one page of a catalogue, one batch of stock checks, a few imports. A cron tick and the admin's "run now" button
 * both call `runDueJobs`, which claims a job with an atomic update (so two callers never work the same job), works it
 * for a time budget, and leaves the cursor in the row so the next call carries on. A job that dies mid-step is found by
 * its stale lock and re-queued. Failures back off, and after the last attempt a job is left FAILED (the dead-letter list).
 */
const LOCK_STALE_MS = 10 * 60_000;
const PAGE = 50;
const STOCK_BATCH = 40;
const IMPORT_BATCH = 8;
const MIRROR_BATCH = 4;
const ORDER_BATCH = 15;
/** Kinds that must not run twice at once for the same supplier. */
const EXCLUSIVE: SyncJobKind[] = ["DISCOVER", "STOCK_SYNC", "ORDER_SYNC", "IMAGE_MIRROR"];
const KIND_LABEL: Partial<Record<SyncJobKind, string>> = { DISCOVER: "catalogue", STOCK_SYNC: "stock", ORDER_SYNC: "order status", IMAGE_MIRROR: "image copy" };

export { buildContext };

const ACTIVE = ["QUEUED", "RUNNING"] as const;
export const OPEN_ORDER = ["SUBMITTED", "CONFIRMED", "SHIPPED"] as const;

export async function enqueueJob(input: { kind: SyncJobKind; supplierId: string; params?: Record<string, unknown>; adminId?: string | null }): Promise<SupplierSyncJob> {
  const supplier = await prisma.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const settings = await getSettings();
  if (input.kind !== "HEALTH_CHECK") {
    if (settings.importsPaused) throw new AppError(409, "IMPORTS_PAUSED", "Importing is paused in Sourcing Settings");
    if (supplier.paused) throw new AppError(409, "SUPPLIER_PAUSED", "This supplier is paused");
    if (supplier.verification === "SUSPENDED") throw new AppError(409, "SUPPLIER_SUSPENDED", "This supplier is suspended");
    if (supplier.connection === "DISCONNECTED") throw new AppError(409, "SUPPLIER_DISCONNECTED", "This supplier is disconnected");
  }
  if (input.kind === "IMAGE_MIRROR" && !storageConfigured()) throw new AppError(503, "STORAGE_DISABLED", "Object storage is not set up, so images cannot be copied");
  if (EXCLUSIVE.includes(input.kind)) {
    const running = await prisma.supplierSyncJob.findFirst({ where: { supplierId: supplier.id, kind: input.kind, status: { in: [...ACTIVE] } }, select: { id: true } });
    if (running) throw new AppError(409, "JOB_ALREADY_RUNNING", `A ${KIND_LABEL[input.kind] ?? "sync"} job is already queued or running for this supplier`);
  }
  const job = await prisma.supplierSyncJob.create({ data: { supplierId: supplier.id, kind: input.kind, params: (input.params ?? {}) as Prisma.InputJsonValue, createdById: input.adminId ?? null } });
  await logEvent({ level: "INFO", kind: "JOB_QUEUED", message: `${input.kind} queued for ${supplier.name}`, supplierId: supplier.id, jobId: job.id });
  return job;
}

export async function cancelJob(id: string): Promise<SupplierSyncJob> {
  const job = await prisma.supplierSyncJob.findUnique({ where: { id } });
  if (!job) throw new AppError(404, "NOT_FOUND", "Job not found");
  if (job.status === "QUEUED") return prisma.supplierSyncJob.update({ where: { id }, data: { status: "CANCELLED", finishedAt: new Date(), cancelRequested: true } });
  if (job.status === "RUNNING") return prisma.supplierSyncJob.update({ where: { id }, data: { cancelRequested: true } });
  throw new AppError(409, "JOB_FINISHED", "That job has already finished");
}

export async function retryJob(id: string): Promise<SupplierSyncJob> {
  const job = await prisma.supplierSyncJob.findUnique({ where: { id } });
  if (!job) throw new AppError(404, "NOT_FOUND", "Job not found");
  if (job.status !== "FAILED" && job.status !== "CANCELLED") throw new AppError(409, "JOB_NOT_RETRYABLE", "Only failed or cancelled jobs can be retried");
  if (job.supplierId && EXCLUSIVE.includes(job.kind)) {
    const running = await prisma.supplierSyncJob.findFirst({ where: { supplierId: job.supplierId, kind: job.kind, status: { in: [...ACTIVE] } }, select: { id: true } });
    if (running) throw new AppError(409, "JOB_ALREADY_RUNNING", "Another job of this kind is already queued or running for this supplier");
  }
  return prisma.supplierSyncJob.update({ where: { id }, data: { status: "QUEUED", attempts: 0, error: null, cancelRequested: false, runAfter: new Date(), finishedAt: null, lockedAt: null } });
}

async function recoverStale(now: Date): Promise<number> {
  const stale = await prisma.supplierSyncJob.findMany({ where: { status: "RUNNING", lockedAt: { lt: new Date(now.getTime() - LOCK_STALE_MS) } } });
  for (const j of stale) {
    const attempts = j.attempts + 1;
    const dead = attempts >= j.maxAttempts;
    await prisma.supplierSyncJob.update({ where: { id: j.id }, data: dead ? { status: "FAILED", attempts, error: "The worker stopped responding and the retry limit was reached", finishedAt: now, lockedAt: null } : { status: "QUEUED", attempts, lockedAt: null, runAfter: now } });
    await logEvent({ level: "WARN", kind: "JOB_RECOVERED", message: `${j.kind} job recovered after a stalled worker${dead ? " and moved to the dead-letter list" : ""}`, supplierId: j.supplierId, jobId: j.id });
  }
  return stale.length;
}

async function claim(now: Date, settings: SourcingSettings): Promise<SupplierSyncJob | null> {
  const candidates = await prisma.supplierSyncJob.findMany({ where: { status: "QUEUED", runAfter: { lte: now } }, orderBy: { createdAt: "asc" }, take: 10, include: { supplier: { select: { paused: true, verification: true } } } });
  for (const c of candidates) {
    if (c.kind !== "HEALTH_CHECK" && (settings.importsPaused || c.supplier?.paused || c.supplier?.verification === "SUSPENDED")) continue; // stay queued while paused
    const got = await prisma.supplierSyncJob.updateMany({ where: { id: c.id, status: "QUEUED" }, data: { status: "RUNNING", lockedAt: now, startedAt: c.startedAt ?? now } });
    if (got.count === 1) return prisma.supplierSyncJob.findUnique({ where: { id: c.id } });
  }
  return null;
}

type StepResult = { done: boolean; cursor?: Prisma.InputJsonValue; total?: number | null; addDone?: number; addFailed?: number };

/** Fetch full variants for suppliers whose list call only returns a summary (CJdropshipping), then import. */
export async function importSupplierProduct(supplierProductId: string, opts: { publish: boolean }): Promise<ImportResult> {
  const sp = await prisma.supplierProduct.findUnique({ where: { id: supplierProductId }, include: { supplier: true, variants: { select: { id: true, externalId: true } } } });
  if (!sp) throw new AppError(404, "NOT_FOUND", "Supplier product not found");
  const adapter = getAdapter(sp.supplier.integration);
  if (adapter.getProduct && sp.variants.some((v) => v.externalId.endsWith(":summary"))) {
    const now = new Date();
    const full = await adapter.getProduct(buildContext(sp.supplier, now), sp.externalId);
    const res = await ingestProduct(sp.supplier, { ...full, categoryPath: full.categoryPath ?? sp.categoryPath ?? undefined }, now, null);
    if (res.outcome === "FAILED") throw new AppError(422, "LISTING_INVALID", "The supplier's full product detail failed validation");
    const stale = sp.variants.filter((v) => v.externalId.endsWith(":summary")).map((v) => v.id);
    const real = await prisma.supplierVariant.count({ where: { supplierProductId: sp.id, externalId: { not: { endsWith: ":summary" } } } });
    if (stale.length && real > 0) await prisma.supplierVariant.deleteMany({ where: { id: { in: stale } } });
  }
  return importProduct(supplierProductId, opts);
}

async function stepDiscover(job: SupplierSyncJob, supplier: Supplier, adapter: SupplierAdapter, now: Date, settings: SourcingSettings): Promise<StepResult> {
  if (!adapter.listProducts) throw new AppError(501, "NOT_SUPPORTED", "This integration cannot list products");
  const params = (job.params ?? {}) as { full?: boolean; maxProducts?: number; keyword?: string; categoryId?: string };
  const cur = (job.cursor ?? {}) as { cursor?: string | null; imported?: number };
  const incremental = !params.full && adapter.capabilities.incrementalSync && supplier.lastDiscoveredAt;
  const page = await adapter.listProducts(buildContext(supplier, now), {
    cursor: cur.cursor ?? null, pageSize: PAGE, ...(params.keyword ? { keyword: params.keyword } : {}), ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    countryCode: "US", ...(incremental && supplier.lastDiscoveredAt ? { modifiedSince: supplier.lastDiscoveredAt } : {}),
  });
  let ok = 0; let bad = 0; let imported = cur.imported ?? 0;
  const cap = params.maxProducts ?? Number.MAX_SAFE_INTEGER;
  const startDone = job.done + job.failed;
  for (const item of page.items) {
    if (startDone + ok + bad >= cap) break;
    try {
      const r = await ingestProduct(supplier, item, now, job.id);
      if (r.outcome === "FAILED" || !r.supplierProductId) { bad += 1; continue; }
      ok += 1;
      const sp = await prisma.supplierProduct.findUnique({ where: { id: r.supplierProductId }, select: { productId: true, status: true } });
      if (sp?.productId) await applyPricingAndStock(r.supplierProductId, { now, settings });
      else if (r.outcome === "CREATED" && settings.autoImport && supplier.verification === "VERIFIED" && supplier.connection === "CONNECTED" && imported < settings.maxImportsPerRun) {
        imported += 1;
        await importSupplierProduct(r.supplierProductId, { publish: supplier.autoPublish }).catch((e) => logEvent({ level: "WARN", kind: "AUTO_IMPORT_FAILED", message: String(e instanceof Error ? e.message : e), supplierId: supplier.id, jobId: job.id, supplierProductId: r.supplierProductId }));
      }
    } catch (e) {
      bad += 1;
      await logEvent({ level: "ERROR", kind: "INGEST_ERROR", message: `Listing ${item.externalId}: ${e instanceof Error ? e.message : String(e)}`, supplierId: supplier.id, jobId: job.id });
    }
  }
  const finished = page.next === null || startDone + ok + bad >= cap;
  if (finished) await finishDiscovery(job, supplier, now, !!params.full || !incremental, page.next === null && !page.partial);
  return { done: finished, cursor: { cursor: page.next, imported }, total: page.total ?? null, addDone: ok, addFailed: bad };
}

/** After a COMPLETE full catalogue pass, products the supplier no longer lists become unavailable (with a safety check). */
async function finishDiscovery(job: SupplierSyncJob, supplier: Supplier, now: Date, full: boolean, complete: boolean): Promise<void> {
  await prisma.supplier.update({ where: { id: supplier.id }, data: { lastDiscoveredAt: now } });
  if (!full || !complete || !job.startedAt) return;
  const known = await prisma.supplierProduct.count({ where: { supplierId: supplier.id, status: { notIn: ["SUPPLIER_UNAVAILABLE", "ARCHIVED", "IMPORT_FAILED", "REJECTED"] } } });
  const missing = await prisma.supplierProduct.findMany({ where: { supplierId: supplier.id, lastSyncedAt: { lt: job.startedAt }, status: { notIn: ["SUPPLIER_UNAVAILABLE", "ARCHIVED", "IMPORT_FAILED", "REJECTED"] } }, select: { id: true, productId: true } });
  if (missing.length === 0) return;
  if (known > 4 && missing.length > known / 2) {
    await logEvent({ level: "WARN", kind: "MASS_DISAPPEARANCE", message: `${missing.length} of ${known} products vanished from the feed in one run. Not marking them unavailable; check the supplier.`, supplierId: supplier.id, jobId: job.id });
    return;
  }
  for (const m of missing) {
    await prisma.supplierProduct.update({ where: { id: m.id }, data: { status: "SUPPLIER_UNAVAILABLE", statusReason: "No longer listed by the supplier" } });
    await prisma.supplierVariant.updateMany({ where: { supplierProductId: m.id }, data: { stock: 0, stockAt: now } });
    if (m.productId) await applyPricingAndStock(m.id, { now });
  }
  await logEvent({ level: "INFO", kind: "UNAVAILABLE", message: `${missing.length} product(s) no longer listed by ${supplier.name}`, supplierId: supplier.id, jobId: job.id });
}

async function stepStock(job: SupplierSyncJob, supplier: Supplier, adapter: SupplierAdapter, now: Date, settings: SourcingSettings): Promise<StepResult> {
  if (!adapter.getStock) throw new AppError(501, "NOT_SUPPORTED", "This integration cannot report stock");
  const after = ((job.cursor ?? {}) as { after?: string }).after;
  const rows = await prisma.supplierVariant.findMany({
    where: { supplierProduct: { supplierId: supplier.id, productId: { not: null }, status: { notIn: ["ARCHIVED", "SUSPENDED"] } }, offers: { some: { active: true } }, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" }, take: STOCK_BATCH, include: { supplierProduct: { select: { id: true, externalId: true } } },
  });
  if (rows.length === 0) return { done: true };
  const stock = await adapter.getStock(buildContext(supplier, now), rows.map((r) => ({ externalId: r.externalId, ...(r.sku ? { sku: r.sku } : {}), productExternalId: r.supplierProduct.externalId })));
  const touched = new Set<string>();
  let ok = 0;
  for (const r of rows) {
    if (!stock.has(r.externalId)) continue; // not reported: keep the old figure; it will age out on its own
    await prisma.supplierVariant.update({ where: { id: r.id }, data: { stock: stock.get(r.externalId) ?? null, stockAt: now } });
    touched.add(r.supplierProduct.id);
    ok += 1;
  }
  for (const id of touched) await applyPricingAndStock(id, { now, settings });
  return { done: rows.length < STOCK_BATCH, cursor: { after: rows[rows.length - 1]!.id }, addDone: ok };
}

/** Copies pictures for a few imported products per step; a product with a failed picture is retried by the next sweep. */
async function stepMirror(job: SupplierSyncJob, supplier: Supplier): Promise<StepResult> {
  if (!storageConfigured()) throw new AppError(503, "STORAGE_DISABLED", "Object storage is not set up, so images cannot be copied");
  const after = ((job.cursor ?? {}) as { after?: string }).after;
  const rows = await prisma.supplierProduct.findMany({
    where: { supplierId: supplier.id, productId: { not: null }, imagesCheckedAt: null, status: { notIn: ["ARCHIVED", "SUSPENDED"] }, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" }, take: MIRROR_BATCH, select: { id: true },
  });
  if (rows.length === 0) return { done: true };
  let ok = 0; let bad = 0;
  for (const r of rows) {
    try {
      const out = await mirrorProductImages(r.id);
      if (out.failed > 0) bad += 1; else ok += 1;
    } catch (e) {
      if (e instanceof AppError && e.code === "STORAGE_DISABLED") throw e;
      bad += 1;
      await logEvent({ level: "WARN", kind: "IMAGE_COPY_ERROR", message: e instanceof Error ? e.message : String(e), supplierId: supplier.id, jobId: job.id, supplierProductId: r.id });
    }
  }
  return { done: rows.length < MIRROR_BATCH, cursor: { after: rows[rows.length - 1]!.id }, addDone: ok, addFailed: bad };
}

/** Asks the supplier for the status and tracking of orders that were placed through its API, a batch per step. */
async function stepOrderSync(job: SupplierSyncJob, supplier: Supplier, adapter: SupplierAdapter, now: Date): Promise<StepResult> {
  if (!adapter.getOrder) throw new AppError(501, "NOT_SUPPORTED", "This integration cannot report order status");
  const after = ((job.cursor ?? {}) as { after?: string }).after;
  const rows = await prisma.supplierOrder.findMany({
    where: { supplierId: supplier.id, manual: false, externalOrderId: { not: null }, status: { in: [...OPEN_ORDER] }, ...(after ? { id: { gt: after } } : {}) },
    orderBy: { id: "asc" }, take: ORDER_BATCH, select: { id: true },
  });
  if (rows.length === 0) return { done: true };
  let ok = 0; let bad = 0;
  for (const r of rows) {
    try {
      await syncSupplierOrder(r.id, now);
      ok += 1;
    } catch (e) {
      // a rejected login stops the whole job; one order the supplier cannot find does not
      if (e instanceof AppError && (e.code === "SUPPLIER_AUTH" || e.code === "SUPPLIER_RATE_LIMITED" || e.code === "CREDENTIALS_MISSING")) throw e;
      bad += 1;
      await logEvent({ level: "WARN", kind: "ORDER_SYNC_ERROR", message: e instanceof Error ? e.message : String(e), supplierId: supplier.id, jobId: job.id });
    }
  }
  return { done: rows.length < ORDER_BATCH, cursor: { after: rows[rows.length - 1]!.id }, addDone: ok, addFailed: bad };
}

async function stepImport(job: SupplierSyncJob): Promise<StepResult> {
  const p = (job.params ?? {}) as { ids?: string[]; publish?: boolean };
  const ids = p.ids ?? [];
  const from = ((job.cursor ?? {}) as { index?: number }).index ?? 0;
  const slice = ids.slice(from, from + IMPORT_BATCH);
  let ok = 0; let bad = 0;
  for (const id of slice) {
    try {
      const r = await importSupplierProduct(id, { publish: !!p.publish });
      if (r.status === "IMPORTED" || r.status === "PUBLISHED") ok += 1; else bad += 1;
    } catch (e) {
      bad += 1;
      await logEvent({ level: "WARN", kind: "IMPORT_ERROR", message: e instanceof Error ? e.message : String(e), supplierId: job.supplierId, jobId: job.id, supplierProductId: id });
    }
  }
  return { done: from + IMPORT_BATCH >= ids.length, cursor: { index: from + IMPORT_BATCH }, total: ids.length, addDone: ok, addFailed: bad };
}

export async function runHealthCheck(supplier: Supplier, now: Date): Promise<{ ok: boolean; detail: string }> {
  let result: { ok: boolean; detail: string };
  try {
    result = await getAdapter(supplier.integration).healthCheck(buildContext(supplier, now));
  } catch (e) {
    result = { ok: false, detail: e instanceof Error ? e.message.slice(0, 300) : "Health check failed" };
    if (e instanceof AppError && (e.code === "CREDENTIALS_MISSING" || e.code === "CREDENTIAL_KEY_MISSING")) {
      await prisma.supplier.update({ where: { id: supplier.id }, data: { lastHealthAt: now, lastHealthOk: false, lastHealthDetail: result.detail, connection: "AWAITING_CREDENTIALS" } });
      return result;
    }
  }
  const connection = supplier.connection === "DISCONNECTED" ? "DISCONNECTED" : result.ok ? "CONNECTED" : "ERROR";
  await prisma.supplier.update({ where: { id: supplier.id }, data: { lastHealthAt: now, lastHealthOk: result.ok, lastHealthDetail: result.detail.slice(0, 300), connection } });
  await logEvent({ level: result.ok ? "INFO" : "WARN", kind: "HEALTH_CHECK", message: `${supplier.name}: ${result.detail}`, supplierId: supplier.id });
  return result;
}

async function work(job: SupplierSyncJob, now: Date, settings: SourcingSettings): Promise<void> {
  const fresh = await prisma.supplierSyncJob.findUnique({ where: { id: job.id } });
  if (!fresh) return;
  if (fresh.cancelRequested) {
    await prisma.supplierSyncJob.update({ where: { id: job.id }, data: { status: "CANCELLED", finishedAt: now, lockedAt: null } });
    await logEvent({ level: "INFO", kind: "JOB_CANCELLED", message: `${job.kind} cancelled`, supplierId: job.supplierId, jobId: job.id });
    return;
  }
  const supplier = job.supplierId ? await prisma.supplier.findUnique({ where: { id: job.supplierId } }) : null;
  try {
    if (!supplier) throw new AppError(404, "NOT_FOUND", "The supplier no longer exists");
    if (job.kind === "HEALTH_CHECK") {
      const r = await runHealthCheck(supplier, now);
      await prisma.supplierSyncJob.update({ where: { id: job.id }, data: { status: r.ok ? "SUCCEEDED" : "FAILED", finishedAt: now, lockedAt: null, done: r.ok ? 1 : 0, failed: r.ok ? 0 : 1, error: r.ok ? null : r.detail } });
      return;
    }
    const adapter = getAdapter(supplier.integration);
    const step: StepResult = job.kind === "DISCOVER" ? await stepDiscover(fresh, supplier, adapter, now, settings) : job.kind === "STOCK_SYNC" ? await stepStock(fresh, supplier, adapter, now, settings) : job.kind === "ORDER_SYNC" ? await stepOrderSync(fresh, supplier, adapter, now) : job.kind === "IMAGE_MIRROR" ? await stepMirror(fresh, supplier) : await stepImport(fresh);
    await prisma.supplierSyncJob.update({
      where: { id: job.id },
      data: { done: { increment: step.addDone ?? 0 }, failed: { increment: step.addFailed ?? 0 }, ...(step.cursor !== undefined ? { cursor: step.cursor } : {}), ...(step.total !== undefined ? { total: step.total } : {}), ...(step.done ? { status: "SUCCEEDED", finishedAt: new Date(), lockedAt: null, error: null } : { status: "QUEUED", lockedAt: null, runAfter: new Date() }) },
    });
    if (step.done) await logEvent({ level: "INFO", kind: "JOB_DONE", message: `${job.kind} finished for ${supplier.name}`, supplierId: supplier.id, jobId: job.id });
  } catch (e) {
    const code = e instanceof AppError ? e.code : "ERROR";
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 400);
    const attempts = job.attempts + 1;
    const permanent = code === "SUPPLIER_AUTH" || code === "CREDENTIALS_MISSING" || code === "NOT_SUPPORTED" || code === "INTEGRATION_NOT_AVAILABLE" || code === "NOT_FOUND" || code === "STORAGE_DISABLED";
    const dead = permanent || attempts >= job.maxAttempts;
    const delayMs = code === "SUPPLIER_RATE_LIMITED" ? 15 * 60_000 : Math.min(2 ** attempts * 60_000, 30 * 60_000);
    await prisma.supplierSyncJob.update({ where: { id: job.id }, data: dead ? { status: "FAILED", attempts, error: message, finishedAt: new Date(), lockedAt: null } : { status: "QUEUED", attempts, error: message, lockedAt: null, runAfter: new Date(Date.now() + delayMs) } });
    if (supplier && code === "SUPPLIER_AUTH") await prisma.supplier.update({ where: { id: supplier.id }, data: { connection: "ERROR", lastHealthOk: false, lastHealthDetail: message, lastHealthAt: new Date() } });
    await logEvent({ level: "ERROR", kind: dead ? "JOB_FAILED" : "JOB_RETRY", message: `${job.kind}: ${message}`, supplierId: job.supplierId, jobId: job.id, data: { code, attempts } });
  }
}

/** Works queued jobs for up to `budgetMs`. Safe to call concurrently: each job is claimed atomically. */
export async function runDueJobs(opts: { budgetMs?: number; now?: () => Date } = {}): Promise<{ steps: number; recovered: number }> {
  const clock = opts.now ?? (() => new Date());
  const deadline = Date.now() + (opts.budgetMs ?? 40_000);
  const settings = await getSettings();
  const recovered = await recoverStale(clock());
  let steps = 0;
  while (Date.now() < deadline) {
    const job = await claim(clock(), settings);
    if (!job) break;
    await work(job, clock(), settings);
    steps += 1;
  }
  return { steps, recovered };
}

/**
 * Queues the scheduled work that is due. Catalogue and stock syncs only touch suppliers an admin explicitly switched
 * to automatic. Order-status polling is read-only and applies to every connected supplier that has orders in flight,
 * because a placed order has to be followed whether or not catalogue syncing is on. Each supplier can set its own
 * intervals; anything it leaves blank uses the global value.
 */
export async function scheduleDueJobs(now: Date): Promise<number> {
  const settings = await getSettings();
  if (settings.importsPaused) return 0;
  const suppliers = await prisma.supplier.findMany({ where: { paused: false, connection: "CONNECTED", verification: { not: "SUSPENDED" } } });
  let queued = 0;
  const last = async (supplierId: string, kind: SyncJobKind) => prisma.supplierSyncJob.findFirst({ where: { supplierId, kind, status: { in: ["SUCCEEDED", "FAILED", "QUEUED", "RUNNING"] } }, orderBy: { createdAt: "desc" }, select: { createdAt: true, status: true } });
  const due = (l: { createdAt: Date; status: string } | null, hours: number) => !l || (!ACTIVE.includes(l.status as "QUEUED") && now.getTime() - l.createdAt.getTime() >= hours * 3_600_000);
  const queue = async (kind: SyncJobKind, supplierId: string) => { try { await enqueueJob({ kind, supplierId }); queued += 1; } catch { /* already running or not allowed right now */ } };
  for (const s of suppliers) {
    const caps = getAdapter(s.integration).capabilities;
    const conf = (s.settings ?? {}) as { autoSync?: boolean };
    if (caps.orderStatus) {
      const open = await prisma.supplierOrder.count({ where: { supplierId: s.id, manual: false, externalOrderId: { not: null }, status: { in: [...OPEN_ORDER] } } });
      if (open > 0 && due(await last(s.id, "ORDER_SYNC"), supplierInterval(settings, s.settings, "orderSyncIntervalHours"))) await queue("ORDER_SYNC", s.id);
    }
    if (settings.mirrorImages && storageConfigured()) {
      const waiting = await prisma.supplierProduct.count({ where: { supplierId: s.id, productId: { not: null }, imagesCheckedAt: null, status: { notIn: ["ARCHIVED", "SUSPENDED"] } } });
      if (waiting > 0 && due(await last(s.id, "IMAGE_MIRROR"), 1)) { if (await requestImageMirror(s.id)) queued += 1; }
    }
    if (!conf.autoSync) continue;
    if (caps.listProducts && due(await last(s.id, "DISCOVER"), supplierInterval(settings, s.settings, "discoverIntervalHours"))) await queue("DISCOVER", s.id);
    if (caps.stock && due(await last(s.id, "STOCK_SYNC"), supplierInterval(settings, s.settings, "stockIntervalHours"))) await queue("STOCK_SYNC", s.id);
  }
  return queued;
}
