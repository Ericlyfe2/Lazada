import express, { Router } from "express";
import type { Prisma, SupplierProductStatus } from "@prisma/client";
import { z } from "zod";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { requirePermission } from "../../middleware/admin.js";
import { credentialsEnabled } from "./crypto.js";
import { setCategoryMap, unmappedCategories } from "./categories.js";
import { getFx, setManualFx } from "./fx.js";
import { applyPricingAndStock, mergeIntoProduct } from "./importer.js";
import { cancelJob, enqueueJob, importSupplierProduct, retryJob, runDueJobs, runHealthCheck } from "./jobs.js";
import { createSupplierOrders, submitSupplierOrder, syncSupplierOrder, updateSupplierOrder } from "./orders.js";
import { DEFAULT_RULE, priceOffer } from "./pricing.js";
import { listIntegrations } from "./registry.js";
import { definedOnly, getSettings, updateSettings } from "./settings.js";
import { cleanFilename, getFeedUploadMeta, guessFormat, MAX_UPLOAD_BYTES, removeFeedUpload, saveFeedUpload } from "./feedUpload.js";
import { clearCredentials, createSupplier, disconnect, performance, saveCredentials, setPaused, setVerification, supplierView, updateSupplier } from "./suppliers.js";
import { sellableStock } from "./inventory.js";
import { ensurePlatformSeller } from "./platform.js";
import { csvLine } from "../../lib/csv.js";
import { catalogueAudit, catalogueProgress } from "./audit.js";
import { decimalToMinor, isSupplierCurrency, minorToDecimal } from "./money.js";
import { bumpFeedVersion } from "../../db/redis.js";

export const sourcingRouter = Router();
const view = requirePermission("sourcing:view");
const manage = requirePermission("sourcing:manage");

/** JSON cannot carry BigInt: money goes out as strings of minor units (pesewas / cents). */
function ser<T>(v: T): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
}
const pageQ = z.object({ page: z.coerce.number().int().min(1).default(1), take: z.coerce.number().int().min(1).max(100).default(25), q: z.string().trim().max(100).optional() });

// ---------- overview ----------
sourcingRouter.get("/sourcing/overview", view, async (_req, res) => {
  const now = new Date();
  const day = new Date(now.getTime() - 24 * 3_600_000);
  const [suppliers, byStatus, jobs, jobs24, orders, dupes, unmapped, settings, flow, fx, events] = await Promise.all([
    prisma.supplier.findMany({ select: { connection: true, verification: true, paused: true } }),
    prisma.supplierProduct.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.supplierSyncJob.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.supplierSyncJob.groupBy({ by: ["status"], where: { createdAt: { gte: day } }, _count: { _all: true } }),
    prisma.supplierOrder.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.supplierDuplicate.count({ where: { state: "PENDING" } }),
    unmappedCategories(),
    getSettings(),
    prisma.$queryRaw<{ day: Date; discovered: bigint }[]>`SELECT date_trunc('day', created_at) AS day, COUNT(*) AS discovered FROM supplier_products WHERE created_at > now() - interval '14 days' GROUP BY 1 ORDER BY 1`,
    Promise.all(["EUR", "GBP", "CNY", "GHS"].map(async (c) => ({ currency: c, quote: await getFx(c) }))),
    prisma.supplierSyncEvent.findMany({ where: { level: { in: ["WARN", "ERROR"] } }, orderBy: { createdAt: "desc" }, take: 8, select: { id: true, level: true, kind: true, message: true, createdAt: true, supplierId: true } }),
  ]);
  const progress = await catalogueProgress();
  const count = (rows: { status: string; _count: { _all: number } }[], s: string) => rows.find((r) => r.status === s)?._count._all ?? 0;
  res.json(ser({
    progress,
    suppliers: { total: suppliers.length, connected: suppliers.filter((s) => s.connection === "CONNECTED").length, awaiting: suppliers.filter((s) => s.connection === "AWAITING_CREDENTIALS" || s.connection === "DRAFT").length, errored: suppliers.filter((s) => s.connection === "ERROR").length, paused: suppliers.filter((s) => s.paused).length, verified: suppliers.filter((s) => s.verification === "VERIFIED").length },
    products: { total: byStatus.reduce((a, r) => a + r._count._all, 0), byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])) },
    attention: { duplicates: dupes, unmappedCategories: unmapped.length, priceReview: count(byStatus, "PRICE_REVIEW"), needsReview: count(byStatus, "NEEDS_REVIEW"), failedImports: count(byStatus, "IMPORT_FAILED"), deadLetterJobs: count(jobs, "FAILED") },
    jobs: { queued: count(jobs, "QUEUED"), running: count(jobs, "RUNNING"), succeeded24h: count(jobs24, "SUCCEEDED"), failed24h: count(jobs24, "FAILED") },
    orders: Object.fromEntries(orders.map((r) => [r.status, r._count._all])),
    discoveredPerDay: flow.map((r) => ({ day: r.day.toISOString().slice(0, 10), count: Number(r.discovered) })),
    fx: fx.map((f) => ({ currency: f.currency, usdPerUnit: f.quote ? f.quote.scaled.toString() : null, at: f.quote?.at ?? null, source: f.quote?.source ?? null, stale: f.quote ? now.getTime() - f.quote.at.getTime() > settings.rule.maxFxAgeHours * 3_600_000 : null })),
    importsPaused: settings.importsPaused, credentialsEnabled: credentialsEnabled(), recentProblems: events,
  }));
});

sourcingRouter.get("/sourcing/integrations", view, (_req, res) => {
  res.json({ items: listIntegrations(), credentialsEnabled: credentialsEnabled() });
});

// ---------- suppliers ----------
const supplierBody = z.object({
  name: z.string().trim().min(2).max(120), businessName: z.string().trim().max(160).optional(), kind: z.enum(["DOMESTIC", "GHANAIAN", "INTERNATIONAL"]), country: z.string().trim().min(2).max(60),
  city: z.string().trim().max(80).optional(), address: z.string().trim().max(240).optional(), category: z.string().trim().max(120).optional(), contactName: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(160).optional(), phone: z.string().trim().max(40).optional(), website: z.string().trim().url().max(240).optional(),
  integration: z.enum(["CSV_FEED", "JSON_FEED", "XML_FEED", "CJ_DROPSHIPPING", "SHOPIFY", "WOOCOMMERCE", "DAWUROBO", "MANUAL"]),
  endpointUrl: z.string().trim().url().max(500).refine((u) => u.startsWith("https://"), "Must be an https:// address").optional(), authType: z.string().trim().max(60).optional(),
  currencies: z.array(z.string().refine(isSupplierCurrency, "Unsupported currency")).max(5).optional(), destinations: z.array(z.string().length(2)).max(10).optional(),
  agreementStatus: z.string().trim().max(120).optional(), notes: z.string().trim().max(1000).optional(),
});
const settingsPatch = z.object({
  currency: z.string().refine(isSupplierCurrency).optional(), fromCountry: z.string().length(2).optional(), autoSync: z.boolean().optional(), inStockUnits: z.number().int().min(1).max(1000).nullable().optional(),
  discoverIntervalHours: z.number().int().min(1).max(24 * 14).nullable().optional(), stockIntervalHours: z.number().int().min(1).max(24 * 7).nullable().optional(), orderSyncIntervalHours: z.number().int().min(1).max(24 * 7).nullable().optional(),
  rule: z.object({
    markupBps: z.number().int().min(0).max(100_000), fixedMarkupMinor: z.number().int().min(0).max(100_000_000), minProfitMinor: z.number().int().min(0).max(100_000_000), minMarginBps: z.number().int().min(0).max(9_000),
    defaultShippingMinor: z.number().int().min(0).max(100_000_000), customsBps: z.number().int().min(0).max(10_000), otherFeeBps: z.number().int().min(0).max(10_000), fixedFeeMinor: z.number().int().min(0).max(100_000_000),
    roundToMinor: z.number().int().min(0).max(100_000), minRetailMinor: z.number().int().min(0).nullable(), maxRetailMinor: z.number().int().min(0).nullable(), maxFxAgeHours: z.number().int().min(1).max(24 * 30),
  }).strict().partial().optional(),
}).strict();

sourcingRouter.get("/sourcing/suppliers", view, async (_req, res) => {
  const rows = await prisma.supplier.findMany({ orderBy: { name: "asc" } });
  const counts = await prisma.supplierProduct.groupBy({ by: ["supplierId"], _count: { _all: true } });
  const uploads = await prisma.supplierFeedUpload.findMany({ select: { supplierId: true, filename: true, format: true, sizeBytes: true, products: true, createdAt: true } });
  res.json(ser({ items: rows.map((s) => ({ ...supplierView(s), products: counts.find((c) => c.supplierId === s.id)?._count._all ?? 0, feedUpload: uploads.find((u) => u.supplierId === s.id) ?? null })) }));
});

sourcingRouter.post("/sourcing/suppliers", manage, async (req, res) => {
  const s = await createSupplier(parse(supplierBody, req.body));
  res.status(201).json(ser(supplierView(s)));
});

sourcingRouter.get("/sourcing/suppliers/:id", view, async (req, res) => {
  const s = await prisma.supplier.findUnique({ where: { id: param(req, "id") } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  res.json(ser(supplierView(s)));
});

sourcingRouter.patch("/sourcing/suppliers/:id", manage, async (req, res) => {
  const body = parse(supplierBody.partial().extend({ autoPublish: z.boolean().optional(), autoFulfil: z.boolean().optional(), settings: settingsPatch.optional() }).strict(), req.body);
  res.json(ser(supplierView(await updateSupplier(param(req, "id"), body))));
});

// A feed file is sent as the raw request body (application/octet-stream) so it is not held to the 100 KB JSON limit.
sourcingRouter.put("/sourcing/suppliers/:id/feed-file", manage, express.raw({ type: "application/octet-stream", limit: MAX_UPLOAD_BYTES }), async (req, res) => {
  const q = parse(z.object({ filename: z.string().max(200).optional(), format: z.enum(["csv", "json", "xml"]).optional() }), req.query);
  const filename = cleanFilename(q.filename);
  const format = guessFormat(filename, q.format);
  if (!format) throw new AppError(400, "UPLOAD_FORMAT", "Choose the file type: csv, json or xml");
  if (!Buffer.isBuffer(req.body)) throw new AppError(415, "UPLOAD_CONTENT_TYPE", "Send the file as the request body with Content-Type application/octet-stream");
  res.json(ser(await saveFeedUpload(param(req, "id"), { filename, format, body: req.body, adminId: requireUser(req) })));
});

sourcingRouter.get("/sourcing/suppliers/:id/feed-file", view, async (req, res) => res.json({ upload: ser(await getFeedUploadMeta(param(req, "id"))) }));

sourcingRouter.delete("/sourcing/suppliers/:id/feed-file", manage, async (req, res) => {
  await removeFeedUpload(param(req, "id"));
  res.json({ ok: true });
});

sourcingRouter.put("/sourcing/suppliers/:id/credentials", manage, async (req, res) => {
  const { fields } = parse(z.object({ fields: z.record(z.string().max(60), z.string().max(2000)) }).strict(), req.body);
  res.json(ser(supplierView(await saveCredentials(param(req, "id"), fields))));
});

sourcingRouter.delete("/sourcing/suppliers/:id/credentials", manage, async (req, res) => {
  res.json(ser(supplierView(await clearCredentials(param(req, "id")))));
});

sourcingRouter.post("/sourcing/suppliers/:id/test", manage, async (req, res) => {
  const s = await prisma.supplier.findUnique({ where: { id: param(req, "id") } });
  if (!s) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const result = await runHealthCheck(s, new Date());
  res.json({ ...result, supplier: ser(supplierView(await prisma.supplier.findUniqueOrThrow({ where: { id: s.id } }))) });
});

sourcingRouter.post("/sourcing/suppliers/:id/verification", manage, async (req, res) => {
  const { state, note } = parse(z.object({ state: z.enum(["VERIFIED", "UNVERIFIED", "SUSPENDED"]), note: z.string().trim().max(300).optional() }).strict(), req.body);
  res.json(ser(supplierView(await setVerification(param(req, "id"), state, note))));
});

sourcingRouter.post("/sourcing/suppliers/:id/pause", manage, async (req, res) => res.json(ser(supplierView(await setPaused(param(req, "id"), true)))));
sourcingRouter.post("/sourcing/suppliers/:id/resume", manage, async (req, res) => res.json(ser(supplierView(await setPaused(param(req, "id"), false)))));
sourcingRouter.post("/sourcing/suppliers/:id/disconnect", manage, async (req, res) => res.json(ser(supplierView(await disconnect(param(req, "id"))))));

sourcingRouter.get("/sourcing/performance", view, async (_req, res) => res.json({ items: await performance() }));

// ---------- catalogue / discovery / import queue ----------
const STATUSES = ["DISCOVERED", "IMPORT_PENDING", "IMPORTING", "IMPORTED", "NEEDS_REVIEW", "APPROVED", "PUBLISHED", "OUT_OF_STOCK", "PRICE_REVIEW", "SUPPLIER_UNAVAILABLE", "SUSPENDED", "ARCHIVED", "IMPORT_FAILED", "REJECTED"] as const;
sourcingRouter.get("/sourcing/products", view, async (req, res) => {
  const q = parse(pageQ.extend({ supplierId: z.string().uuid().optional(), status: z.enum(STATUSES).optional(), imported: z.enum(["yes", "no"]).optional() }), req.query);
  const where: Prisma.SupplierProductWhereInput = {
    ...(q.supplierId ? { supplierId: q.supplierId } : {}), ...(q.status ? { status: q.status } : {}),
    ...(q.imported === "yes" ? { productId: { not: null } } : q.imported === "no" ? { productId: null } : {}),
    ...(q.q ? { OR: [{ title: { contains: q.q, mode: "insensitive" } }, { externalId: { contains: q.q } }, { brand: { contains: q.q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.supplierProduct.findMany({ where, orderBy: { updatedAt: "desc" }, skip: (q.page - 1) * q.take, take: q.take, include: { supplier: { select: { name: true } }, variants: { select: { costMinor: true, stock: true } } } }),
    prisma.supplierProduct.count({ where }),
  ]);
  res.json(ser({
    total, page: q.page, take: q.take,
    items: rows.map((r) => ({
      id: r.id, supplierId: r.supplierId, supplier: r.supplier.name, externalId: r.externalId, title: r.title, brand: r.brand, categoryPath: r.categoryPath, currency: r.currency, status: r.status, statusReason: r.statusReason,
      productId: r.productId, image: (Array.isArray(r.images) ? r.images[0] : null) ?? null, variants: r.variants.length,
      costFromMinor: r.variants.length ? r.variants.reduce((m, v) => (v.costMinor < m ? v.costMinor : m), r.variants[0]!.costMinor) : null, updatedAt: r.updatedAt,
    })),
  }));
});

/** The staged catalogue as a spreadsheet. Costs are admin-only, which this route already is. */
sourcingRouter.get("/sourcing/catalogue.csv", view, async (_req, res) => {
  const rows = await prisma.supplierProduct.findMany({ orderBy: [{ supplierId: "asc" }, { createdAt: "asc" }], take: 20_000, include: { supplier: { select: { name: true } }, variants: { select: { costMinor: true, stock: true } } } });
  const lines = rows.map((r) => csvLine([r.supplier.name, r.externalId, r.title, r.brand, r.categoryPath, r.status, r.statusReason, r.currency,
    r.variants.length ? minorToDecimal(r.variants.reduce((m, v) => (v.costMinor < m ? v.costMinor : m), r.variants[0]!.costMinor)) : null,
    r.variants.every((v) => v.stock === null) ? null : r.variants.reduce((a, v) => a + (v.stock ?? 0), 0), r.productId]));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="sourced-catalogue.csv"');
  res.send([csvLine(["supplier", "supplier_product_id", "title", "brand", "supplier_category", "status", "reason", "currency", "cost_from", "stock", "product_id"]), ...lines].join("\r\n"));
});

sourcingRouter.get("/sourcing/audit", view, async (_req, res) => res.json(await catalogueAudit()));

sourcingRouter.get("/sourcing/products/:id", view, async (req, res) => {
  const sp = await prisma.supplierProduct.findUnique({ where: { id: param(req, "id") }, include: { supplier: { select: { id: true, name: true, verification: true } }, variants: { include: { offers: { include: { calcs: { orderBy: { createdAt: "desc" }, take: 5 } } } } }, duplicates: true } });
  if (!sp) throw new AppError(404, "NOT_FOUND", "Supplier product not found");
  // the untouched supplier payload stays server-side; it can hold fields we never normalised
  res.json(ser({ ...sp, raw: undefined }));
});

sourcingRouter.post("/sourcing/products/:id/import", manage, async (req, res) => {
  const { publish } = parse(z.object({ publish: z.boolean() }).strict(), req.body);
  res.json(ser(await importSupplierProduct(param(req, "id"), { publish })));
});

sourcingRouter.post("/sourcing/products/import-batch", manage, async (req, res) => {
  const { supplierId, ids, publish } = parse(z.object({ supplierId: z.string().uuid(), ids: z.array(z.string().uuid()).min(1).max(200), publish: z.boolean() }).strict(), req.body);
  const found = await prisma.supplierProduct.count({ where: { id: { in: ids }, supplierId } });
  if (found !== ids.length) throw new AppError(400, "WRONG_SUPPLIER", "Every selected product must belong to the chosen supplier");
  const job = await enqueueJob({ kind: "IMPORT", supplierId, params: { ids, publish }, adminId: requireUser(req) });
  res.status(202).json(ser(job));
});

// Everything not yet imported from one supplier (optionally one of its categories), 200 at a time.
sourcingRouter.post("/sourcing/products/import-matching", manage, async (req, res) => {
  const { supplierId, categoryPath, publish } = parse(z.object({ supplierId: z.string().uuid(), categoryPath: z.string().trim().min(1).max(300).optional(), publish: z.boolean() }).strict(), req.body);
  const where: Prisma.SupplierProductWhereInput = { supplierId, productId: null, status: "DISCOVERED", ...(categoryPath ? { categoryPath } : {}) };
  const [rows, total] = await Promise.all([prisma.supplierProduct.findMany({ where, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200 }), prisma.supplierProduct.count({ where })]);
  if (rows.length === 0) throw new AppError(409, "NOTHING_TO_IMPORT", "Nothing is waiting to be imported for that choice");
  const job = await enqueueJob({ kind: "IMPORT", supplierId, params: { ids: rows.map((r) => r.id), publish }, adminId: requireUser(req) });
  res.status(202).json(ser({ selected: rows.length, remaining: total - rows.length, job }));
});

sourcingRouter.post("/sourcing/products/:id/action", manage, async (req, res) => {
  const { action } = parse(z.object({ action: z.enum(["archive", "suspend", "restore", "approve-price", "reprice", "reject"]) }).strict(), req.body);
  const sp = await prisma.supplierProduct.findUnique({ where: { id: param(req, "id") } });
  if (!sp) throw new AppError(404, "NOT_FOUND", "Supplier product not found");
  if (action === "approve-price" || action === "reprice") {
    if (!sp.productId) throw new AppError(409, "NOT_IMPORTED", "Import the product first");
    const r = await applyPricingAndStock(sp.id, { approvePriceMove: action === "approve-price" });
    return void res.json(ser({ ...r, product: await prisma.supplierProduct.findUnique({ where: { id: sp.id }, select: { status: true, statusReason: true } }) }));
  }
  const to: SupplierProductStatus = action === "archive" ? "ARCHIVED" : action === "reject" ? "REJECTED" : action === "suspend" ? "SUSPENDED" : sp.productId ? "IMPORTED" : "DISCOVERED";
  await prisma.supplierProduct.update({ where: { id: sp.id }, data: { status: to, statusReason: action === "restore" ? null : `Set by an admin (${action})` } });
  if (sp.productId && action !== "restore") {
    await prisma.product.update({ where: { id: sp.productId }, data: { status: "DRAFT" } });
    await bumpFeedVersion();
  }
  res.json({ status: to });
});

sourcingRouter.post("/sourcing/products/:id/publish", manage, async (req, res) => {
  const { live } = parse(z.object({ live: z.boolean() }).strict(), req.body);
  const sp = await prisma.supplierProduct.findUnique({ where: { id: param(req, "id") }, include: { supplier: true } });
  if (!sp) throw new AppError(404, "NOT_FOUND", "Supplier product not found");
  if (!sp.productId) throw new AppError(409, "NOT_IMPORTED", "Import the product first");
  if (live) {
    if (sp.supplier.verification === "SUSPENDED" || sp.supplier.paused) throw new AppError(409, "SUPPLIER_BLOCKED", "This supplier is paused or suspended");
    if (["PRICE_REVIEW", "NEEDS_REVIEW", "SUSPENDED", "ARCHIVED", "SUPPLIER_UNAVAILABLE", "REJECTED"].includes(sp.status)) throw new AppError(409, "NEEDS_ATTENTION", `Resolve the ${sp.status.toLowerCase().replace("_", " ")} first`);
  }
  await prisma.product.update({ where: { id: sp.productId }, data: { status: live ? "ACTIVE" : "DRAFT" } });
  await prisma.supplierProduct.update({ where: { id: sp.id }, data: { status: live ? "PUBLISHED" : "IMPORTED", statusReason: null } });
  await bumpFeedVersion();
  if (live) await applyPricingAndStock(sp.id);
  res.json({ status: live ? "PUBLISHED" : "IMPORTED" });
});

// ---------- category mapping ----------
sourcingRouter.get("/sourcing/category-map", view, async (req, res) => {
  const { supplierId } = parse(z.object({ supplierId: z.string().uuid().optional() }), req.query);
  const [maps, unmapped, categories] = await Promise.all([
    prisma.supplierCategoryMap.findMany({ where: supplierId ? { supplierId } : {}, orderBy: { createdAt: "desc" }, take: 200 }),
    unmappedCategories(supplierId),
    prisma.category.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  res.json({ maps, unmapped, categories });
});

sourcingRouter.put("/sourcing/category-map", manage, async (req, res) => {
  const b = parse(z.object({ supplierId: z.string().uuid(), externalCategory: z.string().trim().min(1).max(300), categoryId: z.string().uuid() }).strict(), req.body);
  await setCategoryMap(b.supplierId, b.externalCategory, b.categoryId);
  res.json({ ok: true });
});

// ---------- duplicates ----------
sourcingRouter.get("/sourcing/duplicates", view, async (req, res) => {
  const q = parse(pageQ.extend({ state: z.enum(["PENDING", "MERGED", "KEPT_SEPARATE", "EXCLUDED"]).default("PENDING") }), req.query);
  const where = { state: q.state };
  const [rows, total] = await Promise.all([
    prisma.supplierDuplicate.findMany({ where, orderBy: [{ score: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.take, take: q.take, include: { supplierProduct: { include: { supplier: { select: { name: true } }, variants: { select: { id: true, name: true, costMinor: true } } } } } }),
    prisma.supplierDuplicate.count({ where }),
  ]);
  const prods = await prisma.product.findMany({ where: { id: { in: rows.map((r) => r.candidateProductId) } }, select: { id: true, title: true, brand: true, status: true, variants: { select: { id: true, name: true } }, images: { orderBy: { sort: "asc" }, take: 1, select: { url: true } } } });
  res.json(ser({ total, page: q.page, take: q.take, items: rows.map((r) => ({ id: r.id, confidence: r.confidence, score: r.score, reason: r.reason, state: r.state, incoming: { id: r.supplierProduct.id, title: r.supplierProduct.title, brand: r.supplierProduct.brand, supplier: r.supplierProduct.supplier.name, image: (Array.isArray(r.supplierProduct.images) ? r.supplierProduct.images[0] : null) ?? null, variants: r.supplierProduct.variants }, existing: prods.find((p) => p.id === r.candidateProductId) ?? null })) }));
});

sourcingRouter.post("/sourcing/duplicates/:id/merge", manage, async (req, res) => {
  const { mapping } = parse(z.object({ mapping: z.record(z.string(), z.string()).optional() }).strict(), req.body);
  const d = await prisma.supplierDuplicate.findUnique({ where: { id: param(req, "id") } });
  if (!d) throw new AppError(404, "NOT_FOUND", "Duplicate record not found");
  if (d.state !== "PENDING") throw new AppError(409, "ALREADY_DECIDED", "This duplicate was already decided");
  await mergeIntoProduct(d.supplierProductId, d.candidateProductId, mapping);
  res.json({ ok: true });
});

sourcingRouter.post("/sourcing/duplicates/:id/separate", manage, async (req, res) => {
  const d = await prisma.supplierDuplicate.findUnique({ where: { id: param(req, "id") } });
  if (!d) throw new AppError(404, "NOT_FOUND", "Duplicate record not found");
  if (d.state !== "PENDING") throw new AppError(409, "ALREADY_DECIDED", "This duplicate was already decided");
  await prisma.supplierDuplicate.update({ where: { id: d.id }, data: { state: "KEPT_SEPARATE" } });
  // Once nothing else is pending for this listing, it may be imported as its own product.
  const open = await prisma.supplierDuplicate.count({ where: { supplierProductId: d.supplierProductId, state: "PENDING", confidence: { in: ["EXACT", "LIKELY"] } } });
  if (open === 0) await prisma.supplierProduct.update({ where: { id: d.supplierProductId }, data: { status: "DISCOVERED", statusReason: "Duplicate review finished: ready to import as a separate product" } });
  res.json({ ok: true });
});

// ---------- pricing, fx, settings ----------
sourcingRouter.get("/sourcing/settings", view, async (_req, res) => res.json(await getSettings()));

const settingsBody = z.object({
  importsPaused: z.boolean(), autoImport: z.boolean(), maxImportsPerRun: z.number().int().min(0).max(500), stockFreshHours: z.number().int().min(1).max(24 * 14), stockBuffer: z.number().int().min(0).max(1000),
  priceReviewBps: z.number().int().min(100).max(10_000), discoverIntervalHours: z.number().int().min(1).max(24 * 14), stockIntervalHours: z.number().int().min(1).max(24 * 7), orderSyncIntervalHours: z.number().int().min(1).max(24 * 7), mirrorImages: z.boolean(), rule: settingsPatch.shape.rule,
  scopedRules: z.array(z.object({
    scope: z.enum(["category", "brand", "product"]), key: z.string().trim().min(1).max(200),
    rule: z.object({ markupBps: z.number().int().min(0).max(100_000), fixedMarkupMinor: z.number().int().min(0).max(100_000_000), minProfitMinor: z.number().int().min(0).max(100_000_000), minMarginBps: z.number().int().min(0).max(9_000) }).strict().partial(),
  }).strict()).max(200),
}).partial().strict().refine((o) => Object.keys(o).length > 0, "Nothing to change");
sourcingRouter.put("/sourcing/settings", manage, async (req, res) => {
  const body = parse(settingsBody, req.body);
  res.json(await updateSettings(body as Parameters<typeof updateSettings>[0]));
});

sourcingRouter.get("/sourcing/fx", view, async (_req, res) => {
  const settings = await getSettings();
  const now = Date.now();
  const rows = await Promise.all(["EUR", "GBP", "CNY", "GHS"].map(async (currency) => {
    const q = await getFx(currency);
    return { currency, usdPerUnit: q ? q.scaled.toString() : null, at: q?.at ?? null, source: q?.source ?? null, stale: q ? now - q.at.getTime() > settings.rule.maxFxAgeHours * 3_600_000 : null };
  }));
  res.json({ items: rows, maxAgeHours: settings.rule.maxFxAgeHours });
});

sourcingRouter.put("/sourcing/fx", manage, async (req, res) => {
  const b = parse(z.object({ currency: z.string().refine(isSupplierCurrency), rate: z.string().trim().min(1).max(20), source: z.string().trim().min(2).max(120) }).strict(), req.body);
  const q = await setManualFx(b.currency, b.rate, b.source);
  res.json(ser({ currency: b.currency, usdPerUnit: q.scaled, at: q.at, source: q.source }));
});

sourcingRouter.post("/sourcing/pricing/preview", view, async (req, res) => {
  const b = parse(z.object({ cost: z.string().trim().min(1).max(14), currency: z.string().refine(isSupplierCurrency), shipping: z.string().trim().max(14).optional(), rule: settingsPatch.shape.rule }).strict(), req.body);
  const cost = decimalToMinor(b.cost);
  if (cost === null) throw new AppError(400, "VALIDATION_ERROR", "Enter the cost as a plain number such as 12.50");
  const ship = b.shipping ? decimalToMinor(b.shipping) : null;
  const settings = await getSettings();
  const fx = await getFx(b.currency);
  const r = priceOffer({ costMinor: cost, currency: b.currency, fxScaled: fx?.scaled ?? null, fxAt: fx?.at ?? null, shippingMinor: ship, now: new Date() }, { ...DEFAULT_RULE, ...settings.rule, ...definedOnly(b.rule) });
  res.json(ser({ ...r, fxSource: fx?.source ?? null, retail: r.retailMinor === null ? null : minorToDecimal(r.retailMinor) }));
});

// ---------- inventory ----------
sourcingRouter.get("/sourcing/inventory", view, async (req, res) => {
  const q = parse(pageQ.extend({ supplierId: z.string().uuid().optional(), state: z.enum(["fresh", "stale", "unknown"]).optional() }), req.query);
  const settings = await getSettings();
  const now = new Date();
  const freshAfter = new Date(now.getTime() - settings.stockFreshHours * 3_600_000);
  const where: Prisma.SupplierVariantWhereInput = {
    supplierProduct: { productId: { not: null }, ...(q.supplierId ? { supplierId: q.supplierId } : {}), ...(q.q ? { title: { contains: q.q, mode: "insensitive" } } : {}) },
    ...(q.state === "fresh" ? { stockAt: { gte: freshAfter }, stock: { not: null } } : q.state === "stale" ? { stockAt: { lt: freshAfter } } : q.state === "unknown" ? { stock: null } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.supplierVariant.findMany({ where, orderBy: { updatedAt: "desc" }, skip: (q.page - 1) * q.take, take: q.take, include: { supplierProduct: { select: { id: true, title: true, status: true, supplier: { select: { name: true } } } } } }),
    prisma.supplierVariant.count({ where }),
  ]);
  res.json(ser({ total, page: q.page, take: q.take, freshHours: settings.stockFreshHours, buffer: settings.stockBuffer, items: rows.map((v) => ({ id: v.id, supplierProductId: v.supplierProduct.id, product: v.supplierProduct.title, supplier: v.supplierProduct.supplier.name, variant: v.name, sku: v.sku, reported: v.stock, reportedAt: v.stockAt, sellable: sellableStock(v.stock, v.stockAt, now, settings), status: v.supplierProduct.status })) }));
});

// ---------- jobs ----------
sourcingRouter.get("/sourcing/jobs", view, async (req, res) => {
  const q = parse(pageQ.extend({ status: z.enum(["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"]).optional(), supplierId: z.string().uuid().optional() }), req.query);
  const where: Prisma.SupplierSyncJobWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}) };
  const [rows, total] = await Promise.all([
    prisma.supplierSyncJob.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.take, take: q.take, include: { supplier: { select: { name: true } } } }),
    prisma.supplierSyncJob.count({ where }),
  ]);
  res.json(ser({ total, page: q.page, take: q.take, items: rows.map(({ params: _p, cursor: _c, ...j }) => ({ ...j, supplier: j.supplier?.name ?? null })) }));
});

sourcingRouter.post("/sourcing/suppliers/:id/jobs", manage, async (req, res) => {
  const b = parse(z.object({ kind: z.enum(["HEALTH_CHECK", "DISCOVER", "STOCK_SYNC", "ORDER_SYNC", "IMAGE_MIRROR"]), full: z.boolean().optional(), maxProducts: z.number().int().min(1).max(5000).optional(), keyword: z.string().trim().max(100).optional() }).strict(), req.body);
  const job = await enqueueJob({ kind: b.kind, supplierId: param(req, "id"), params: { ...(b.full !== undefined ? { full: b.full } : {}), ...(b.maxProducts ? { maxProducts: b.maxProducts } : {}), ...(b.keyword ? { keyword: b.keyword } : {}) }, adminId: requireUser(req) });
  res.status(202).json(ser(job));
});

sourcingRouter.post("/sourcing/jobs/run", manage, async (req, res) => {
  const { seconds } = parse(z.object({ seconds: z.number().int().min(5).max(40) }).strict(), req.body);
  res.json(await runDueJobs({ budgetMs: seconds * 1000 }));
});
sourcingRouter.post("/sourcing/jobs/:id/cancel", manage, async (req, res) => res.json(ser(await cancelJob(param(req, "id")))));
sourcingRouter.post("/sourcing/jobs/:id/retry", manage, async (req, res) => res.json(ser(await retryJob(param(req, "id")))));

// ---------- integration log ----------
sourcingRouter.get("/sourcing/events", view, async (req, res) => {
  const q = parse(pageQ.extend({ level: z.enum(["INFO", "WARN", "ERROR"]).optional(), supplierId: z.string().uuid().optional(), jobId: z.string().uuid().optional() }), req.query);
  const where: Prisma.SupplierSyncEventWhereInput = { ...(q.level ? { level: q.level } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}), ...(q.jobId ? { jobId: q.jobId } : {}), ...(q.q ? { message: { contains: q.q, mode: "insensitive" } } : {}) };
  const [items, total] = await Promise.all([prisma.supplierSyncEvent.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.take, take: q.take }), prisma.supplierSyncEvent.count({ where })]);
  res.json(ser({ items, total, page: q.page, take: q.take }));
});

// ---------- supplier orders & shipments ----------
sourcingRouter.get("/sourcing/orders", view, async (req, res) => {
  const q = parse(pageQ.extend({ status: z.enum(["PENDING", "SUBMITTED", "CONFIRMED", "REJECTED", "SHIPPED", "DELIVERED", "CANCELLED", "FAILED"]).optional(), shipped: z.enum(["yes"]).optional() }), req.query);
  const where: Prisma.SupplierOrderWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.shipped ? { status: { in: ["SHIPPED", "DELIVERED"] } } : {}) };
  const [rows, total] = await Promise.all([
    prisma.supplierOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.take, take: q.take, include: { supplier: { select: { name: true, integration: true } }, shipments: { orderBy: { createdAt: "asc" } } } }),
    prisma.supplierOrder.count({ where }),
  ]);
  res.json(ser({ total, page: q.page, take: q.take, items: rows }));
});

sourcingRouter.post("/sourcing/orders/prepare", manage, async (req, res) => {
  const { orderId } = parse(z.object({ orderId: z.string().uuid() }).strict(), req.body);
  res.status(201).json(ser({ items: await createSupplierOrders(orderId) }));
});
sourcingRouter.post("/sourcing/orders/:id/submit", manage, async (req, res) => res.json(ser(await submitSupplierOrder(param(req, "id")))));
sourcingRouter.post("/sourcing/orders/:id/sync", manage, async (req, res) => res.json(ser(await syncSupplierOrder(param(req, "id")))));
sourcingRouter.patch("/sourcing/orders/:id", manage, async (req, res) => {
  const b = parse(z.object({
    status: z.enum(["SUBMITTED", "CONFIRMED", "REJECTED", "SHIPPED", "DELIVERED", "CANCELLED", "FAILED", "PENDING"]).optional(), externalOrderId: z.string().trim().max(120).optional(), trackingNumber: z.string().trim().max(120).optional(),
    carrier: z.string().trim().max(80).optional(), trackingUrl: z.string().trim().url().max(300).refine((u) => u.startsWith("https://"), "Must be https").optional(), estimatedDelivery: z.coerce.date().nullable().optional(), rejectionReason: z.string().trim().max(300).optional(),
  }).strict(), req.body);
  res.json(ser(await updateSupplierOrder(param(req, "id"), b as Parameters<typeof updateSupplierOrder>[1])));
});

sourcingRouter.get("/sourcing/platform-shop", view, async (_req, res) => {
  const s = await ensurePlatformSeller();
  res.json({ id: s.id, name: s.name, slug: s.slug });
});
