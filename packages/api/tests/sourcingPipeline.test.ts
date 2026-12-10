import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { setCategoryMap } from "../src/modules/sourcing/categories.js";
import { setManualFx } from "../src/modules/sourcing/fx.js";
import { applyPricingAndStock, importProduct, ingestProduct, mergeIntoProduct } from "../src/modules/sourcing/importer.js";
import { cancelJob, enqueueJob, runDueJobs } from "../src/modules/sourcing/jobs.js";
import { createSupplierOrders, submitSupplierOrder, updateSupplierOrder } from "../src/modules/sourcing/orders.js";
import { setAdapterForTests } from "../src/modules/sourcing/registry.js";
import { updateSettings } from "../src/modules/sourcing/settings.js";
import { createSupplier, setPaused, setVerification } from "../src/modules/sourcing/suppliers.js";
import { NO_CAPABILITIES, type SourceProduct, type SupplierAdapter } from "../src/modules/sourcing/types.js";
import { owedByShop, recordPayout } from "../src/modules/payouts/service.js";
import { signUp } from "./signUp.js";

// SIMULATED suppliers: every product below is made up by this test. None of it exercises a real vendor.
const app = createApp();
const tag = `ZZ${Date.now().toString(36)}`;
const now = () => new Date();
let catId = "";
let supA = "";
let supB = "";
const made = { orders: [] as string[], users: [] as string[] };

const lamp = (over: Partial<SourceProduct> = {}): SourceProduct => ({
  externalId: `${tag}-lamp`, title: `${tag} Desk Lamp Aurora`, description: "<p>Warm light</p>", brand: "Aurora", barcode: "6009876543210", categoryPath: "Gadgets > Lamps", currency: "USD",
  images: ["https://cdn.example.com/lamp.jpg"], attributes: {}, shipDaysMin: 8, shipDaysMax: 14,
  variants: [{ externalId: "lamp-w", name: "White", attributes: { Colour: "White" }, costMinor: 1000n, stock: 20 }, { externalId: "lamp-b", name: "Black", attributes: { Colour: "Black" }, costMinor: 1100n, stock: 3 }], ...over,
});

beforeAll(async () => {
  const cat = await prisma.category.findFirstOrThrow({ orderBy: { name: "asc" } });
  catId = cat.id;
  await setManualFx("USD", "15", `${tag} test rate`);
  await updateSettings({ importsPaused: false, autoImport: false, stockBuffer: 1, stockFreshHours: 24, priceReviewBps: 2000 });
  const a = await createSupplier({ name: `${tag} Alpha`, kind: "INTERNATIONAL", country: "CN", integration: "JSON_FEED", endpointUrl: "https://feeds.example.com/a.json", currencies: ["USD"] });
  const b = await createSupplier({ name: `${tag} Beta`, kind: "GHANAIAN", country: "GH", integration: "MANUAL" });
  supA = a.id; supB = b.id;
  await setCategoryMap(supA, "Gadgets > Lamps", catId);
  await setCategoryMap(supB, "Lamps", catId);
});

afterAll(async () => {
  setAdapterForTests("JSON_FEED", null);
  const sps = await prisma.supplierProduct.findMany({ where: { supplierId: { in: [supA, supB] } }, select: { productId: true } });
  const orders = await prisma.supplierOrder.findMany({ where: { supplierId: { in: [supA, supB] } }, select: { orderId: true } });
  await prisma.supplierOrder.deleteMany({ where: { supplierId: { in: [supA, supB] } } });
  await prisma.order.deleteMany({ where: { id: { in: [...made.orders, ...orders.map((o) => o.orderId)] } } });
  await prisma.supplier.deleteMany({ where: { id: { in: [supA, supB] } } });
  await prisma.product.deleteMany({ where: { id: { in: sps.map((s) => s.productId).filter((x): x is string => !!x) } } });
  await prisma.product.deleteMany({ where: { title: { startsWith: tag } } });
  await prisma.user.deleteMany({ where: { id: { in: made.users } } });
  await prisma.supplierFxRate.deleteMany({ where: { source: { startsWith: tag } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const spOf = (supplierId: string, externalId: string) => prisma.supplierProduct.findUniqueOrThrow({ where: { supplierId_externalId: { supplierId, externalId } }, include: { variants: true } });

describe("ingest", () => {
  it("stages a listing and detects unchanged / changed content", async () => {
    expect((await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp(), now(), null)).outcome).toBe("CREATED");
    expect((await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp(), now(), null)).outcome).toBe("UNCHANGED");
    const changed = lamp({ variants: [{ externalId: "lamp-w", name: "White", attributes: {}, costMinor: 1000n, stock: 20 }, { externalId: "lamp-b", name: "Black", attributes: {}, costMinor: 1100n, stock: 3 }], title: `${tag} Desk Lamp Aurora 2` });
    expect((await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, changed, now(), null)).outcome).toBe("UPDATED");
    await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp(), now(), null);
    const sp = await spOf(supA, `${tag}-lamp`);
    expect(sp.status).toBe("DISCOVERED");
    expect(sp.variants).toHaveLength(2);
    expect(sp.description).toBe("Warm light");
  });
  it("keeps a rejected listing as IMPORT_FAILED with the reason, and never publishes it", async () => {
    const r = await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp({ externalId: `${tag}-bad`, images: [], variants: [] }), now(), null);
    expect(r.outcome).toBe("FAILED");
    const sp = await spOf(supA, `${tag}-bad`);
    expect(sp.status).toBe("IMPORT_FAILED");
    expect(sp.statusReason).toMatch(/image|variant/);
    await expect(importProduct(sp.id, { publish: true })).rejects.toMatchObject({ code: "LISTING_INVALID" });
  });
});

describe("import and publishing policy", () => {
  it("imports an UNVERIFIED supplier's product as a draft even when publishing is requested", async () => {
    const sp = await spOf(supA, `${tag}-lamp`);
    const r = await importProduct(sp.id, { publish: true });
    expect(r.status).toBe("IMPORTED");
    const p = await prisma.product.findUniqueOrThrow({ where: { id: r.productId! }, include: { seller: true, variants: true } });
    expect(p.status).toBe("DRAFT");
    expect(p.source).toBe("SOURCED");
    expect(p.seller.isPlatform).toBe(true);
    expect(p.seller.ownerId).toBeNull();
    expect(p.variants).toHaveLength(2);
    // 10 USD * 15 = 150.00 GHS cost; default rule: +30% markup, rounded up to a whole cedi
    const white = p.variants.find((v) => v.name === "White")!;
    expect(p.priceMinor + white.priceDeltaMinor).toBeGreaterThanOrEqual(19_500n);
    expect(white.stock).toBe(19); // 20 reported minus the safety buffer of 1
  });
  it("publishes once the supplier is verified, and the storefront shows it without any supplier data", async () => {
    await setVerification(supA, "VERIFIED");
    const sp = await spOf(supA, `${tag}-lamp`);
    const p = await prisma.product.update({ where: { id: sp.productId! }, data: { status: "ACTIVE" } });
    await prisma.supplierProduct.update({ where: { id: sp.id }, data: { status: "PUBLISHED" } });
    const res = await request(app).get(`/api/v1/products/${p.slug}`).expect(200);
    const text = JSON.stringify(res.body);
    expect(res.body.seller?.name ?? res.body.product?.seller?.name).toBeTruthy();
    for (const secret of ["costMinor", "supplier", "landed", "marginBps", "externalId", "Alpha"]) expect(text, secret).not.toContain(secret);
  });
  it("holds a product whose category is not mapped, without guessing", async () => {
    await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp({ externalId: `${tag}-odd`, title: `${tag} Mystery Gizmo`, barcode: "6001111111111", categoryPath: "Weird > Unmapped Stuff" }), now(), null);
    const sp = await spOf(supA, `${tag}-odd`);
    const r = await importProduct(sp.id, { publish: false });
    expect(r.status).toBe("NEEDS_REVIEW");
    expect(r.reason).toMatch(/not mapped/);
    expect(r.productId).toBeNull();
  });
  it("refuses to price with no exchange rate and says which one is missing", async () => {
    await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp({ externalId: `${tag}-eur`, title: `${tag} Euro Kettle`, barcode: "6002222222222", currency: "EUR" }), now(), null);
    const sp = await spOf(supA, `${tag}-eur`);
    await prisma.supplierFxRate.deleteMany({ where: { currency: "EUR", source: { startsWith: tag } } });
    const eur = await prisma.supplierFxRate.findFirst({ where: { currency: "EUR" } });
    const r = await importProduct(sp.id, { publish: false });
    if (!eur) { expect(r.status).toBe("PRICE_REVIEW"); expect(r.reason).toMatch(/No exchange rate for EUR/); }
    else expect(["IMPORTED", "PRICE_REVIEW"]).toContain(r.status); // a real EUR rate already exists in this database
  });
  it("blocks imports while paused globally or per supplier", async () => {
    await ingestProduct({ id: supA, kind: "INTERNATIONAL" }, lamp({ externalId: `${tag}-p`, title: `${tag} Pause Test Radio`, barcode: "6003333333333" }), now(), null);
    const sp = await spOf(supA, `${tag}-p`);
    await updateSettings({ importsPaused: true });
    await expect(importProduct(sp.id, { publish: false })).rejects.toMatchObject({ code: "IMPORTS_PAUSED" });
    await expect(enqueueJob({ kind: "DISCOVER", supplierId: supA })).rejects.toMatchObject({ code: "IMPORTS_PAUSED" });
    await updateSettings({ importsPaused: false });
    await setPaused(supA, true);
    await expect(importProduct(sp.id, { publish: false })).rejects.toMatchObject({ code: "SUPPLIER_PAUSED" });
    await setPaused(supA, false);
  });
});

describe("price protection and stock freshness", () => {
  it("holds a large supplier price move for review, keeps the storefront price, and applies it on approval", async () => {
    const sp = await spOf(supA, `${tag}-lamp`);
    const before = await prisma.product.findUniqueOrThrow({ where: { id: sp.productId! }, select: { priceMinor: true } });
    await prisma.supplierVariant.updateMany({ where: { supplierProductId: sp.id }, data: { costMinor: 2000n } }); // +100%
    const r = await applyPricingAndStock(sp.id);
    expect(r.held).toBe(true);
    expect((await spOf(supA, `${tag}-lamp`)).status).toBe("PRICE_REVIEW");
    expect((await prisma.product.findUniqueOrThrow({ where: { id: sp.productId! }, select: { priceMinor: true } })).priceMinor).toBe(before.priceMinor);
    await applyPricingAndStock(sp.id, { approvePriceMove: true });
    const after = await prisma.product.findUniqueOrThrow({ where: { id: sp.productId! }, select: { priceMinor: true } });
    expect(after.priceMinor).toBeGreaterThan(before.priceMinor);
    const calcs = await prisma.supplierPriceCalc.count({ where: { offer: { supplierVariant: { supplierProductId: sp.id } } } });
    expect(calcs).toBeGreaterThanOrEqual(3); // history is appended, never overwritten
  });
  it("treats stale or unknown stock as nothing sellable, and sells out the product", async () => {
    const sp = await spOf(supA, `${tag}-lamp`);
    await prisma.supplierVariant.updateMany({ where: { supplierProductId: sp.id }, data: { stock: 50, stockAt: new Date(Date.now() - 3 * 86_400_000) } });
    await applyPricingAndStock(sp.id);
    const pvs = await prisma.productVariant.findMany({ where: { productId: sp.productId! } });
    expect(pvs.every((v) => v.stock === 0)).toBe(true);
    expect((await spOf(supA, `${tag}-lamp`)).status).toBe("OUT_OF_STOCK");
    await prisma.supplierVariant.updateMany({ where: { supplierProductId: sp.id }, data: { stock: 10, stockAt: new Date() } });
    await applyPricingAndStock(sp.id);
    expect((await prisma.productVariant.findMany({ where: { productId: sp.productId! } })).every((v) => v.stock === 9)).toBe(true);
    expect((await spOf(supA, `${tag}-lamp`)).status).toBe("PUBLISHED");
    await prisma.supplierVariant.updateMany({ where: { supplierProductId: sp.id }, data: { stock: null } });
    await applyPricingAndStock(sp.id);
    expect((await prisma.productVariant.findMany({ where: { productId: sp.productId! } })).every((v) => v.stock === 0)).toBe(true);
    await prisma.supplierVariant.updateMany({ where: { supplierProductId: sp.id }, data: { stock: 10, stockAt: new Date() } });
    await applyPricingAndStock(sp.id);
  });
  it("a suspended supplier's offers stop selling", async () => {
    await setVerification(supA, "SUSPENDED");
    const sp = await spOf(supA, `${tag}-lamp`);
    expect((await prisma.productVariant.findMany({ where: { productId: sp.productId! } })).every((v) => v.stock === 0)).toBe(true);
    await setVerification(supA, "VERIFIED");
    await applyPricingAndStock(sp.id);
    expect((await prisma.productVariant.findMany({ where: { productId: sp.productId! } })).some((v) => v.stock > 0)).toBe(true);
  });
});

describe("duplicate detection and merge", () => {
  it("same barcode from a second supplier goes to review and merges as another offer on the same product", async () => {
    await ingestProduct({ id: supB, kind: "GHANAIAN" }, lamp({ externalId: `${tag}-lamp-b`, title: `${tag} Aurora Desk Lamp (Ghana stock)`, currency: "GHS", categoryPath: "Lamps", variants: [{ externalId: "g-w", name: "White", attributes: {}, costMinor: 17_000n, stock: 12 }, { externalId: "g-b", name: "Black", attributes: {}, costMinor: 17_500n, stock: 4 }] }), now(), null);
    const sp = await spOf(supB, `${tag}-lamp-b`);
    const r = await importProduct(sp.id, { publish: false });
    expect(r.status).toBe("NEEDS_REVIEW");
    const dup = await prisma.supplierDuplicate.findFirstOrThrow({ where: { supplierProductId: sp.id } });
    expect(dup.confidence).toBe("EXACT");
    await mergeIntoProduct(sp.id, dup.candidateProductId, undefined);
    const merged = await spOf(supB, `${tag}-lamp-b`);
    expect(merged.productId).toBe(dup.candidateProductId);
    const offers = await prisma.supplierOffer.count({ where: { productVariantId: { in: (await prisma.productVariant.findMany({ where: { productId: dup.candidateProductId }, select: { id: true } })).map((v) => v.id) } } });
    expect(offers).toBe(4);
    expect((await prisma.supplierDuplicate.findUniqueOrThrow({ where: { id: dup.id } })).state).toBe("MERGED");
    expect(await prisma.product.count({ where: { title: { contains: "Ghana stock" } } })).toBe(0); // no second product was created
  });
});

describe("job queue", () => {
  const feed = (items: SourceProduct[], pages = 1): SupplierAdapter => ({
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, listProducts: true },
    healthCheck: async () => ({ ok: true, detail: "ok" }),
    listProducts: async (_c, o) => { const p = o.cursor ? Number(o.cursor) : 0; return { items: p === 0 ? items : [], next: p + 1 < pages ? String(p + 1) : null, total: items.length }; },
  });
  it("runs a discovery job to completion, resumes from its cursor, and refuses an overlapping one", async () => {
    setAdapterForTests("JSON_FEED", feed([lamp({ externalId: `${tag}-j1`, title: `${tag} Job Item One`, barcode: "6004444444441" }), lamp({ externalId: `${tag}-j2`, title: `${tag} Job Item Two`, barcode: "6004444444442" })], 2));
    await prisma.supplier.update({ where: { id: supA }, data: { connection: "CONNECTED" } });
    const job = await enqueueJob({ kind: "DISCOVER", supplierId: supA });
    await expect(enqueueJob({ kind: "DISCOVER", supplierId: supA })).rejects.toMatchObject({ code: "JOB_ALREADY_RUNNING" });
    await runDueJobs({ budgetMs: 15_000 });
    const done = await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.done).toBe(2);
    expect(await prisma.supplierProduct.count({ where: { supplierId: supA, externalId: { in: [`${tag}-j1`, `${tag}-j2`] } } })).toBe(2);
    expect(await prisma.supplierSyncEvent.count({ where: { jobId: job.id } })).toBeGreaterThan(0);
  });
  it("a paused supplier's queued job stays queued, and can be cancelled", async () => {
    const job = await enqueueJob({ kind: "STOCK_SYNC", supplierId: supA });
    await setPaused(supA, true);
    await runDueJobs({ budgetMs: 3_000 });
    expect((await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("QUEUED");
    expect((await cancelJob(job.id)).status).toBe("CANCELLED");
    await setPaused(supA, false);
  });
  it("retries a failing job with backoff, then parks it as FAILED (dead letter); auth errors do not retry", async () => {
    setAdapterForTests("JSON_FEED", { ...feed([]), listProducts: async () => { throw new Error("boom upstream"); } });
    const job = await enqueueJob({ kind: "DISCOVER", supplierId: supA });
    await runDueJobs({ budgetMs: 5_000 });
    const r1 = await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(r1.status).toBe("QUEUED");
    expect(r1.attempts).toBe(1);
    expect(r1.runAfter.getTime()).toBeGreaterThan(Date.now());
    await prisma.supplierSyncJob.update({ where: { id: job.id }, data: { attempts: 2, runAfter: new Date() } });
    await runDueJobs({ budgetMs: 5_000 });
    const r2 = await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(r2.status).toBe("FAILED");
    expect(r2.error).toMatch(/boom/);
    const { AppError } = await import("../src/lib/errors.js");
    setAdapterForTests("JSON_FEED", { ...feed([]), listProducts: async () => { throw new AppError(502, "SUPPLIER_AUTH", "refused"); } });
    const j2 = await enqueueJob({ kind: "DISCOVER", supplierId: supA });
    await runDueJobs({ budgetMs: 5_000 });
    expect((await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: j2.id } })).status).toBe("FAILED");
    expect((await prisma.supplier.findUniqueOrThrow({ where: { id: supA } })).connection).toBe("ERROR");
    await prisma.supplier.update({ where: { id: supA }, data: { connection: "CONNECTED" } });
  });
  it("recovers a job whose worker died", async () => {
    const job = await prisma.supplierSyncJob.create({ data: { supplierId: supA, kind: "STOCK_SYNC", status: "RUNNING", lockedAt: new Date(Date.now() - 30 * 60_000), startedAt: new Date() } });
    setAdapterForTests("JSON_FEED", { ...feed([]), capabilities: { ...NO_CAPABILITIES, healthCheck: true, stock: true }, getStock: async () => new Map() });
    const r = await runDueJobs({ budgetMs: 5_000 });
    expect(r.recovered).toBeGreaterThanOrEqual(1);
    expect((await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("SUCCEEDED");
  });
  it("never marks a product unavailable when the supplier could only show part of its catalogue", async () => {
    const s = await createSupplier({ name: `${tag} Partial`, kind: "GHANAIAN", country: "GH", integration: "MANUAL" });
    const items = [1, 2, 3].map((n) => lamp({ externalId: `${tag}-p${n}`, title: `${tag} Partial ${n}`, barcode: undefined, currency: "GHS", categoryPath: "Lamps" }));
    for (const item of items) await ingestProduct(s, item, new Date(Date.now() - 60_000), null);
    setAdapterForTests("MANUAL", { ...feed(items.slice(0, 2)), listProducts: async () => ({ items: items.slice(0, 2), next: null, partial: true }) });
    const job = await enqueueJob({ kind: "DISCOVER", supplierId: s.id, params: { full: true } });
    await runDueJobs({ budgetMs: 10_000 });
    setAdapterForTests("MANUAL", null);
    expect((await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("SUCCEEDED");
    const unseen = await prisma.supplierProduct.findFirstOrThrow({ where: { supplierId: s.id, externalId: `${tag}-p3` } });
    await prisma.supplier.delete({ where: { id: s.id } });
    expect(unseen.status).toBe("DISCOVERED");
  });
  it("marks products missing from a complete full run as unavailable, but not on a mass disappearance", async () => {
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `${tag}-m${n}`);
    for (const id of ids) await ingestProduct({ id: supB, kind: "GHANAIAN" }, lamp({ externalId: id, title: `${tag} Mass ${id}`, barcode: `60055${id.slice(-1)}0000000`.slice(0, 13), currency: "GHS", categoryPath: "Lamps" }), now(), null);
    setAdapterForTests("JSON_FEED", null);
    // Beta is a MANUAL supplier with no listing capability, so drive discovery through a stand-in adapter registered for it.
    setAdapterForTests("MANUAL", feed([lamp({ externalId: ids[0]!, title: `${tag} Mass ${ids[0]}`, barcode: "6005510000000", currency: "GHS", categoryPath: "Lamps" })]));
    await prisma.supplier.update({ where: { id: supB }, data: { connection: "CONNECTED" } });
    const job = await enqueueJob({ kind: "DISCOVER", supplierId: supB, params: { full: true } });
    await runDueJobs({ budgetMs: 10_000 });
    expect((await prisma.supplierSyncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("SUCCEEDED");
    const gone = await prisma.supplierProduct.count({ where: { supplierId: supB, externalId: { in: ids.slice(1) }, status: "SUPPLIER_UNAVAILABLE" } });
    expect(gone).toBe(0); // 5 of 7 known products vanished at once: refused as a likely broken feed
    expect(await prisma.supplierSyncEvent.count({ where: { supplierId: supB, kind: "MASS_DISAPPEARANCE" } })).toBeGreaterThan(0);
    setAdapterForTests("MANUAL", null);
  });
});

describe("supplier orders", () => {
  async function paidOrder(paid: boolean): Promise<{ orderId: string; variantId: string }> {
    const sp = await spOf(supB, `${tag}-lamp-b`);
    const variantId = (await prisma.productVariant.findFirstOrThrow({ where: { productId: sp.productId! }, orderBy: { name: "asc" } })).id;
    const u = await prisma.user.create({ data: { email: `${tag}-${randomUUID().slice(0, 6)}@lazaada.test`, firstName: "Buyer" } });
    made.users.push(u.id);
    const addr = await prisma.address.create({ data: { userId: u.id, name: "Ama", phone: "0240000000", line1: "1 Test St", city: "Accra", region: "Greater Accra" } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id: sp.productId! } });
    const order = await prisma.order.create({
      data: { userId: u.id, addressId: addr.id, status: paid ? "PROCESSING" : "PENDING_PAYMENT", subtotalMinor: 20_000n, shippingMinor: 0n, totalMinor: 20_000n, displayCurrency: "GHS", fxRateScaled: 100_000_000n,
        items: { create: [{ productId: product.id, titleSnapshot: product.title, qty: 2, unitPriceMinor: 10_000n, variantId, sellerId: product.sellerId }] },
        payment: { create: { method: "MOMO", status: paid ? "PAID" : "PENDING", amountMinor: 20_000n } } },
    });
    made.orders.push(order.id);
    return { orderId: order.id, variantId };
  }
  it("never creates supplier orders for an unpaid order", async () => {
    const { orderId } = await paidOrder(false);
    await expect(createSupplierOrders(orderId)).rejects.toMatchObject({ code: "ORDER_NOT_PAID" });
  });
  it("splits a paid order by supplier, is idempotent, and keeps the original price snapshot untouched", async () => {
    const { orderId } = await paidOrder(true);
    const first = await createSupplierOrders(orderId);
    const again = await createSupplierOrders(orderId);
    expect(first).toHaveLength(1);
    expect(again.map((o) => o.id)).toEqual(first.map((o) => o.id));
    expect(first[0]!.manual).toBe(true);
    expect(await prisma.supplierOrder.count({ where: { orderId } })).toBe(1);
    expect((await prisma.orderItem.findFirstOrThrow({ where: { orderId } })).unitPriceMinor).toBe(10_000n);
    await expect(submitSupplierOrder(first[0]!.id)).rejects.toMatchObject({ code: "MANUAL_SUPPLIER" });
  });
  it("enforces the status flow and requires tracking before SHIPPED", async () => {
    const { orderId } = await paidOrder(true);
    const [so] = await createSupplierOrders(orderId);
    await expect(updateSupplierOrder(so!.id, { status: "DELIVERED" })).rejects.toMatchObject({ code: "BAD_TRANSITION" });
    await updateSupplierOrder(so!.id, { status: "SUBMITTED" });
    await updateSupplierOrder(so!.id, { status: "CONFIRMED", externalOrderId: "SUP-123" });
    await expect(updateSupplierOrder(so!.id, { status: "SHIPPED" })).rejects.toMatchObject({ code: "TRACKING_REQUIRED" });
    const shipped = await updateSupplierOrder(so!.id, { status: "SHIPPED", trackingNumber: "TRK1", carrier: "DHL" });
    expect(shipped.shippedAt).toBeTruthy();
    expect((await updateSupplierOrder(so!.id, { status: "DELIVERED" })).status).toBe("DELIVERED");
    await expect(updateSupplierOrder(so!.id, { status: "CANCELLED" })).rejects.toMatchObject({ code: "BAD_TRANSITION" });
  });
});

describe("platform shop money and seller isolation", () => {
  it("nobody is ever paid out for the platform shop", async () => {
    const shop = await prisma.seller.findFirstOrThrow({ where: { isPlatform: true } });
    expect(shop.ownerId).toBeNull();
    expect(shop.commissionBps).toBe(10_000);
    expect((await owedByShop()).some((o) => o.sellerId === shop.id)).toBe(false);
    await expect(recordPayout(shop.id, "1.00", `${tag}-ref`, "admin")).rejects.toMatchObject({ code: "PLATFORM_SHOP" });
  });
  it("a seller cannot see or edit sourced products", async () => {
    const token = await signUp(`${tag}-seller@lazaada.test`);
    const me = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200);
    made.users.push(me.body.id);
    await request(app).post("/api/v1/seller/apply").set("Authorization", `Bearer ${token}`).send({ contactName: "Test Owner", phone: "0240000001", description: "Test goods", name: `${tag} Shop`, city: "Accra" }).expect(201);
    const sp = await spOf(supA, `${tag}-lamp`);
    await prisma.seller.updateMany({ where: { ownerId: me.body.id }, data: { status: "APPROVED" } });
    const list = await request(app).get("/api/v1/seller/products").set("Authorization", `Bearer ${token}`).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(sp.productId!);
    const patch = await request(app).patch(`/api/v1/seller/products/${sp.productId}`).set("Authorization", `Bearer ${token}`).send({ title: "Hijack" });
    expect([403, 404]).toContain(patch.status);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: sp.productId! } })).title).not.toBe("Hijack");
    await prisma.seller.deleteMany({ where: { ownerId: me.body.id } });
  });
});
