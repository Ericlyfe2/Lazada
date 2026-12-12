import request from "supertest";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CATALOGUE_GROUPS, CATALOGUE_TARGET } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { bumpFeedVersion, redis } from "../src/db/redis.js";
import { recordRate } from "../src/modules/currency/service.js";
import { catalogueProgress } from "../src/modules/sourcing/audit.js";
import { setCategoryMap } from "../src/modules/sourcing/categories.js";
import { importProduct, ingestProduct } from "../src/modules/sourcing/importer.js";
import { mirrorImage, setMirrorNetForTests } from "../src/modules/sourcing/mirror.js";
import { createSupplier, setVerification } from "../src/modules/sourcing/suppliers.js";
import { setObjectStoreForTests } from "../src/modules/uploads/storage.js";
import type { SourceProduct } from "../src/modules/sourcing/types.js";
import { signUp } from "./signUp.js";

// SIMULATED supplier: every product here is made up by this test and removed afterwards.
const app = createApp();
const tag = `CU${Date.now().toString(36)}`;
let admin = "";
let buyer = "";
let supplierId = "";
let categoryId = "";
const slugs: string[] = [];
const ids: string[] = [];
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const listing = (n: string, title: string, over: Partial<SourceProduct> = {}): SourceProduct => ({
  externalId: `${tag}-${n}`, title: `${tag} ${title}`, description: "<p>A product for the test</p>", brand: `${tag}brand`, categoryPath: "Test > Shelf", currency: "GHS",
  images: ["https://cdn.example.com/a.jpg"], attributes: { Model: `M-${n}`, Material: "Steel" },
  variants: [{ externalId: `${n}-v`, name: "Standard", attributes: {}, costMinor: 5000n, stock: 40 }], ...over,
});
async function publish(raw: SourceProduct): Promise<{ productId: string; supplierProductId: string; slug: string }> {
  const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
  const r = await ingestProduct(supplier, raw, new Date(), null);
  const out = await importProduct(r.supplierProductId!, { publish: true });
  expect(out.productId, out.reason).toBeTruthy();
  const p = await prisma.product.update({ where: { id: out.productId! }, data: { status: "ACTIVE" } });
  slugs.push(p.slug); ids.push(p.id);
  await bumpFeedVersion();
  return { productId: p.id, supplierProductId: out.supplierProductId, slug: p.slug };
}
let first: Awaited<ReturnType<typeof publish>>;
let second: Awaited<ReturnType<typeof publish>>;
let baseline = 0;

beforeAll(async () => {
  admin = await signUp(`${tag}-admin@lazaada.test`);
  buyer = await signUp(`${tag}-buyer@lazaada.test`);
  const me = await request(app).get("/api/v1/me").set(auth(admin)).expect(200);
  await prisma.user.update({ where: { id: me.body.id }, data: { isAdmin: true, adminRole: "PRODUCT_MANAGER" } });
  categoryId = (await prisma.category.findUniqueOrThrow({ where: { slug: "automotive" } })).id;
  supplierId = (await createSupplier({ name: `${tag} Supplier`, kind: "GHANAIAN", country: "GH", integration: "MANUAL" })).id;
  await setVerification(supplierId, "VERIFIED");
  await setCategoryMap(supplierId, "Test > Shelf", categoryId);
  baseline = (await catalogueProgress()).verified;
  first = await publish(listing("one", "Torque Wrench"));
  second = await publish(listing("two", "Tyre Inflator", { variants: [{ externalId: "two-v", name: "Standard", attributes: {}, costMinor: 9000n, stock: 5 }] }));
});

afterAll(async () => {
  setObjectStoreForTests(null);
  setMirrorNetForTests({});
  await prisma.cartItem.deleteMany({ where: { variant: { productId: { in: ids } } } });
  await prisma.order.deleteMany({ where: { items: { some: { productId: { in: ids } } } } });
  await prisma.supplier.deleteMany({ where: { id: supplierId } });
  await prisma.product.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: tag.toLowerCase() } } });
  await bumpFeedVersion();
  await prisma.$disconnect();
  redis.disconnect();
});

const titles = async (query: string): Promise<string[]> => (await request(app).get(`/api/v1/products?${query}`).expect(200)).body.items.map((i: { title: string }) => i.title);

describe("catalogue search and product page", () => {
  it("keeps the planning targets at 2,000", () => {
    expect(CATALOGUE_TARGET).toBe(2000);
    expect(new Set(CATALOGUE_GROUPS.flatMap((g) => g.categorySlugs)).size).toBe(CATALOGUE_GROUPS.flatMap((g) => g.categorySlugs).length);
  });
  it("finds by title, brand, model and SKU, and filters by brand, stock, collection and chosen products", async () => {
    const sku = (await prisma.productVariant.findFirstOrThrow({ where: { productId: first.productId } })).sku;
    expect(await titles(`q=${tag}brand`)).toHaveLength(2);
    expect(await titles(`q=M-one`)).toContain(`${tag} Torque Wrench`);
    expect(await titles(`q=${sku}`)).toEqual([`${tag} Torque Wrench`]);
    expect(await titles(`q=%25`)).not.toContain(`${tag} Torque Wrench`); // a wildcard is a plain character
    expect(await titles(`brand=${tag}brand&inStock=true`)).toHaveLength(2);
    expect(await titles(`slugs=${second.slug}`)).toEqual([`${tag} Tyre Inflator`]);
    expect(await titles("collection=no-such-collection")).toEqual([]);
  });
  it("carries the supplier's stated model and specifications to the product page, and never its name", async () => {
    const d = (await request(app).get(`/api/v1/products/${first.slug}`).expect(200)).body;
    expect(d).toMatchObject({ brand: `${tag}brand`, model: "M-one", category: { slug: "automotive" } });
    expect(d.specs).toContainEqual({ label: "Material", value: "Steel" });
    expect(JSON.stringify(d)).not.toContain(`${tag} Supplier`);
  });
  it("returns related products and a 404 for a product that does not exist", async () => {
    const r = (await request(app).get(`/api/v1/products/${first.slug}/related`).expect(200)).body;
    expect([...r.related, ...r.similar].map((p: { slug: string }) => p.slug)).toContain(second.slug);
    await request(app).get("/api/v1/products/no-such-product/related").expect(404);
    await request(app).get("/api/v1/products/no-such-product").expect(404);
  });
  it("builds home shelves and discovery cards only from real products", async () => {
    const s = (await request(app).get("/api/v1/storefront").expect(200)).body;
    for (const shelf of s.shelves) expect(shelf.items.length).toBeGreaterThanOrEqual(2);
    for (const card of s.cards) {
      expect([2, 4]).toContain(card.tiles.length);
      // each tile is labelled, pictures its own product and leads somewhere with products
      expect(new Set(card.tiles.map((t: { imageUrl: string }) => t.imageUrl)).size).toBe(card.tiles.length);
      for (const t of card.tiles) {
        const query = t.to.startsWith("/c/") ? `category=${t.to.slice(3)}` : t.to.split("?")[1];
        expect((await request(app).get(`/api/v1/products?${query}&limit=1`).expect(200)).body.items.length).toBe(1);
      }
    }
    expect(s.shelves.map((x: { key: string }) => x.key)).toContain("supplier");
  });
});

describe("cart, currency and best sellers", () => {
  it("tells the shopper a price changed until they accept it, and freezes the shown total on the order", async () => {
    await recordRate("USD", 8_000_000n, `${tag} rate`);
    const agent = request.agent(app);
    const variant = await prisma.productVariant.findFirstOrThrow({ where: { productId: first.productId } });
    await agent.post("/api/v1/cart/items").set(auth(buyer)).send({ variantId: variant.id, qty: 2 }).expect(201);
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: first.productId } })).priceMinor;
    await prisma.product.update({ where: { id: first.productId }, data: { priceMinor: before + 500n } });
    for (let i = 0; i < 2; i += 1) { // still reported on the next view
      const cart = (await agent.get("/api/v1/cart").set(auth(buyer)).expect(200)).body;
      expect(cart.groups[0].items[0].previousUnitPrice.baseMinor).toBe(Number(before));
      expect(cart.groups[0].items[0].unitPrice.baseMinor).toBe(Number(before) + 500);
    }
    const accepted = (await agent.post("/api/v1/cart/accept-prices").set(auth(buyer)).expect(200)).body;
    expect(accepted.groups[0].items[0].previousUnitPrice).toBeUndefined();

    const order = (await agent.post("/api/v1/orders").set(auth(buyer)).set("X-Currency", "USD")
      .send({ shippingMethod: "standard", paymentMethod: "cod", address: { name: "Ama", phone: "(555) 234-5678", line1: "1 Test Road", city: "Austin", region: "TX", postalCode: "78701" } }).expect(201)).body;
    expect(order.displayCurrency).toBe("USD");
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.displayTotalMinor).toBe(BigInt(order.total.displayMinor));
    await recordRate("USD", 20_000_000n, `${tag} later rate`);
    const later = (await agent.get(`/api/v1/orders/${order.id}`).set(auth(buyer)).expect(200)).body;
    expect(later.total).toEqual(order.total);
    await prisma.fxRate.deleteMany({ where: { source: { startsWith: tag } } });
    await redis.del("fx:GHS:USD");
  });
  it("ranks best selling by real orders, not by the stored counter", async () => {
    await prisma.product.update({ where: { id: second.productId }, data: { soldCount: 999_999 } });
    await bumpFeedVersion();
    const ranked = await titles(`sort=best_selling&brand=${tag}brand`);
    expect(ranked).toEqual([`${tag} Torque Wrench`]); // the other has never been ordered
  });
});

describe("catalogue administration", () => {
  it("counts only verified supplier products towards the target", async () => {
    expect((await catalogueProgress()).verified).toBe(baseline + 2);
    await setVerification(supplierId, "UNVERIFIED");
    expect((await catalogueProgress()).verified).toBe(baseline);
    await setVerification(supplierId, "VERIFIED");
  });
  it("exports the staged catalogue safely, to staff only", async () => {
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    await ingestProduct(supplier, listing("evil", "=HYPERLINK(1) item"), new Date(), null);
    await prisma.supplierProduct.updateMany({ where: { externalId: `${tag}-evil` }, data: { title: "=1+1" } });
    await request(app).get("/api/v1/admin/sourcing/catalogue.csv").expect(401);
    await request(app).get("/api/v1/admin/sourcing/catalogue.csv").set(auth(buyer)).expect(403);
    const csv = (await request(app).get("/api/v1/admin/sourcing/catalogue.csv").set(auth(admin)).expect(200)).text;
    expect(csv).toContain("'=1+1");
    const audit = (await request(app).get("/api/v1/admin/sourcing/audit").set(auth(admin)).expect(200)).body;
    expect(audit.target).toBe(2000);
    expect(audit.shortfall).toBe(2000 - audit.verified);
  });
  it("keeps a rejected listing rejected when the supplier sends it again", async () => {
    await request(app).post(`/api/v1/admin/sourcing/products/${second.supplierProductId}/action`).set(auth(admin)).send({ action: "reject" }).expect(200);
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    await ingestProduct(supplier, listing("two", "Tyre Inflator"), new Date(), null);
    expect((await prisma.supplierProduct.findUniqueOrThrow({ where: { id: second.supplierProductId } })).status).toBe("REJECTED");
    await request(app).post(`/api/v1/admin/sourcing/products/${second.supplierProductId}/publish`).set(auth(admin)).send({ live: true }).expect(409);
    await request(app).get(`/api/v1/products/${second.slug}`).expect(404);
  });
});

describe("supplier pictures", () => {
  const serve = (body: Buffer) => ({ resolve: async () => ["93.184.216.34"], fetchImpl: (async () => new Response(new Uint8Array(body), { status: 200 })) as unknown as typeof fetch });
  const make = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: "#3366aa" } }).jpeg().toBuffer();
  it("makes a card thumbnail, and refuses pictures that are too small or truncated", async () => {
    const kept = new Map<string, Buffer>();
    setObjectStoreForTests({ put: async (key: string, body: Buffer) => { kept.set(key, body); return `https://files.test/bucket/${key}`; } });
    const m = await mirrorImage("https://cdn.example.com/p.jpg", serve(await make(1200, 800)));
    expect(m).toMatchObject({ width: 1200, height: 800 });
    const thumb = await sharp(kept.get(m.thumbUrl.replace("https://files.test/bucket/", ""))!).metadata();
    expect([thumb.format, thumb.width, thumb.height]).toEqual(["webp", 360, 240]);
    await expect(mirrorImage("https://cdn.example.com/s.jpg", serve(await make(199, 199)))).rejects.toMatchObject({ code: "IMAGE_DIMENSIONS" });
    const whole = await make(1200, 800);
    await expect(mirrorImage("https://cdn.example.com/t.jpg", serve(whole.subarray(0, 500)))).rejects.toMatchObject({ code: "IMAGE_BROKEN" });
  });
});
