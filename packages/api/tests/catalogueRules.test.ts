import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { DEFAULT_SETTINGS, ruleFor } from "../src/modules/sourcing/settings.js";
import { createSupplier } from "../src/modules/sourcing/suppliers.js";
import { ingestProduct } from "../src/modules/sourcing/importer.js";
import { signUp } from "./signUp.js";

// SIMULATED supplier listings, removed afterwards.
const app = createApp();
const tag = `CR${Date.now().toString(36)}`;
let admin = "";
let supplierId = "";
const auth = () => ({ Authorization: `Bearer ${admin}` });

beforeAll(async () => {
  admin = await signUp(`${tag}-admin@lazaada.test`);
  const me = await request(app).get("/api/v1/me").set(auth()).expect(200);
  await prisma.user.update({ where: { id: me.body.id }, data: { isAdmin: true, adminRole: "PRODUCT_MANAGER" } });
  supplierId = (await createSupplier({ name: `${tag} Supplier`, kind: "GHANAIAN", country: "GH", integration: "MANUAL" })).id;
});
afterAll(async () => {
  await prisma.supplierSyncJob.deleteMany({ where: { supplierId } });
  await prisma.supplier.deleteMany({ where: { id: supplierId } });
  await prisma.user.deleteMany({ where: { email: { startsWith: tag.toLowerCase() } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("pricing rules by category, brand and product", () => {
  const settings = { ...DEFAULT_SETTINGS, scopedRules: [
    { scope: "category" as const, key: "beauty", rule: { markupBps: 1000, minMarginBps: 500 } },
    { scope: "brand" as const, key: "Acme", rule: { markupBps: 2000 } },
    { scope: "product" as const, key: "acme-soap", rule: { markupBps: 4000 } },
  ] };
  it("lets the most specific rule win and keeps what it does not set", () => {
    const bps = (p: { category: string; brand: string | null; slug?: string }) => ruleFor(settings, { rule: { markupBps: 5000 } }, p).markupBps;
    expect(bps({ category: "fashion", brand: null })).toBe(5000);
    expect(bps({ category: "beauty", brand: null })).toBe(1000);
    expect(bps({ category: "beauty", brand: "ACME" })).toBe(2000);
    expect(bps({ category: "beauty", brand: "Acme", slug: "acme-soap" })).toBe(4000);
    expect(ruleFor(settings, {}, { category: "beauty", brand: "Acme" }).minMarginBps).toBe(500);
  });
  it("saves the list through the admin settings and can empty it again", async () => {
    const entry = { scope: "brand", key: `${tag}brand`, rule: { markupBps: 2500 } };
    await request(app).put("/api/v1/admin/sourcing/settings").set(auth()).send({ scopedRules: [entry] }).expect(200);
    expect((await request(app).get("/api/v1/admin/sourcing/settings").set(auth()).expect(200)).body.scopedRules).toEqual([entry]);
    await request(app).put("/api/v1/admin/sourcing/settings").set(auth()).send({ scopedRules: [] }).expect(200);
  });
  it("refuses a rule that is not a margin or markup", async () => {
    await request(app).put("/api/v1/admin/sourcing/settings").set(auth()).send({ scopedRules: [{ scope: "brand", key: "x", rule: { maxFxAgeHours: 1 } }] }).expect(400);
  });
});

describe("import everything waiting", () => {
  it("queues one supplier category, and says so when nothing is waiting", async () => {
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    for (const [n, categoryPath] of [["a", "Tools"], ["b", "Tools"], ["c", "Toys"]] as const) {
      await ingestProduct(supplier, { externalId: `${tag}-${n}`, title: `${tag} Item ${n}`, description: "<p>test</p>", categoryPath, currency: "GHS", images: ["https://cdn.example.com/a.jpg"], attributes: {}, variants: [{ externalId: `${n}-v`, name: "Standard", attributes: {}, costMinor: 5000n, stock: 3 }] }, new Date(), null);
    }
    const send = (body: object) => request(app).post("/api/v1/admin/sourcing/products/import-matching").set(auth()).send(body);
    expect((await send({ supplierId, categoryPath: "Tools", publish: false }).expect(202)).body).toMatchObject({ selected: 2, remaining: 0 });
    await send({ supplierId, categoryPath: "Nothing here", publish: false }).expect(409);
  });
});

describe("changes started by another website", () => {
  const add = () => request(app).post("/api/v1/cart/items").send({ variantId: "00000000-0000-0000-0000-000000000000", qty: 1 });
  it("are refused, while our own pages and providers are not", async () => {
    expect((await add().set("Sec-Fetch-Site", "cross-site").set("Origin", "https://evil.example").expect(403)).body.error.code).toBe("CROSS_SITE_BLOCKED");
    expect((await add().set("Sec-Fetch-Site", "same-origin")).status).not.toBe(403);
    expect((await add()).status).not.toBe(403);
    await request(app).get("/api/v1/products?limit=1").set("Sec-Fetch-Site", "cross-site").expect(200);
  });
});
