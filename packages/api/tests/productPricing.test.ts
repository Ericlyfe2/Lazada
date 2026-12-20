import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

/** Cost and margin records, the confirm step, pictures, and showing the dollar price in cedis. */
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const api = (path: string) => `/api/v1${path}`;
const SHOP = `pricing-shop-${stamp}`;
let admin: string;
let adminId: string;
let productId: string;
let slug: string;

const asAdmin = (verb: "get" | "post" | "patch" | "put", path: string) => request(app)[verb](api(`/admin${path}`)).set({ Authorization: `Bearer ${admin}` });
const draft = {
  competitorPrice: "2389", competitorName: "Some US shop", competitorUrl: "https://shop.example.test/hp", competitorCheckedAt: "2026-12-20",
  supplierName: "", supplierCost: null, shipping: "100", duties: "0", taxes: "0", localDelivery: "0", other: "50", method: "MARGIN", value: "20",
};
const save = (over: Record<string, unknown> = {}) => asAdmin("put", `/products/${productId}/pricing`).send({ ...draft, ...over });
const activate = () => asAdmin("patch", `/products/${productId}`).send({ status: "ACTIVE" });

beforeAll(async () => {
  admin = await signUp(`pricing-admin-${stamp}@lazaada.test`);
  adminId = (await request(app).get(api("/me")).set({ Authorization: `Bearer ${admin}` }).expect(200)).body.id;
  await prisma.user.update({ where: { id: adminId }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const category = await prisma.category.findUniqueOrThrow({ where: { slug: "computers" } });
  const seller = await prisma.seller.create({ data: { name: "Pricing Shop", slug: SHOP, city: "Austin, TX" } });
  slug = `priced-laptop-${stamp}`;
  productId = (await prisma.product.create({
    data: { sellerId: seller.id, categoryId: category.id, title: "Priced Laptop", slug, priceMinor: 149_999n, status: "DRAFT",
      specs: { "Photo credit": "Somebody, CC BY 4.0" }, images: { create: [{ url: "https://img.example.test/old.jpg" }] }, variants: { create: [{ name: "Default", sku: `PR-${stamp}`, stock: 5 }] } },
  })).id;
});

afterAll(async () => {
  await prisma.product.deleteMany({ where: { id: productId } });
  await prisma.seller.deleteMany({ where: { slug: SHOP } });
  await prisma.adminAction.deleteMany({ where: { actorId: adminId } });
  await prisma.user.deleteMany({ where: { id: adminId } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("cost and selling price", () => {
  it("records the competitor's $2,389 as a reference only: no cost, no quote, no price change, no publishing", async () => {
    const v = (await save().expect(200)).body;
    expect(v.pricing).toMatchObject({ competitorPrice: "2389.00", supplierCost: null, costVerifiedAt: null });
    expect(v.quote).toBeNull();
    expect(v.product.price).toBe("1499.99");
    expect(v.checks).toContain("PRICE_PENDING");
    expect((await asAdmin("post", `/products/${productId}/pricing/verify`).expect(409)).body.error.code).toBe("PRICING_INCOMPLETE");
    expect((await activate().expect(409)).body.error.code).toBe("PRICE_NOT_VERIFIED");
  });

  it("previews $1,000 + $100 + $50 at 20% margin as $1,437.50 without charging it yet", async () => {
    const v = (await save({ supplierName: "Real Supplier", supplierCost: "1000" }).expect(200)).body;
    expect(v.quote).toMatchObject({ landed: "1150.00", selling: "1437.50", profit: "287.50", marginBps: 2000, markupBps: 2500 });
    expect(v.product.price).toBe("1499.99");
  });

  it("applies the price only when confirmed, and then allows publishing", async () => {
    const v = (await asAdmin("post", `/products/${productId}/pricing/verify`).expect(200)).body;
    expect(v.product.price).toBe("1437.50");
    expect(v.checks).not.toContain("PRICE_PENDING");
    await activate().expect(200);
    const shop = (await request(app).get(api(`/products/${slug}`)).expect(200)).body;
    expect(shop.price.baseMinor).toBe(143_750);
    expect(JSON.stringify(shop)).not.toMatch(/2389|Real Supplier|supplier/i);
  });

  it("withdraws the confirmation when a cost changes, without moving the live price; a note alone does not", async () => {
    let v = (await save({ supplierName: "Real Supplier", supplierCost: "1000", reviewNote: "check the screen size" }).expect(200)).body;
    expect(v.pricing.costVerifiedAt).not.toBeNull();
    expect(v.checks).toContain("NEEDS_REVIEW");
    v = (await save({ supplierName: "Real Supplier", supplierCost: "1100" }).expect(200)).body;
    expect(v.pricing.costVerifiedAt).toBeNull();
    expect(v.product.price).toBe("1437.50");
    expect(v.quote.selling).toBe("1562.50");
  });

  it("converts a supplier's cedi cost with the recorded rate and refuses to confirm a stale one", async () => {
    await prisma.supplierFxRate.create({ data: { currency: "GHS", rateScaled: 8_000_000n, source: `test ${stamp}`, fetchedAt: new Date() } });
    const v = (await save({ supplierName: "Accra Supplier", supplierCurrency: "GHS", supplierCost: "10000" }).expect(200)).body;
    expect(v.quote).toMatchObject({ supplierCostUsd: "800.00", landed: "950.00", selling: "1187.50" });
    await prisma.supplierFxRate.updateMany({ where: { source: `test ${stamp}` }, data: { fetchedAt: new Date(Date.now() - 72 * 3_600_000) } });
    await prisma.supplierFxRate.create({ data: { currency: "CNY", rateScaled: 14_000_000n, source: `test ${stamp}`, fetchedAt: new Date(Date.now() - 72 * 3_600_000) } });
    await save({ supplierName: "Old Rate", supplierCurrency: "CNY", supplierCost: "7000" }).expect(200);
    expect((await asAdmin("post", `/products/${productId}/pricing/verify`).expect(409)).body.error.code).toBe("STALE_FX");
    await prisma.supplierFxRate.deleteMany({ where: { source: `test ${stamp}` } });
  });

  it("rejects negative costs, impossible margins and bad links", async () => {
    for (const bad of [{ shipping: "-1" }, { supplierCost: "-5" }, { supplierCost: "0" }, { value: "100" }, { value: "-1" }, { competitorUrl: "javascript:alert(1)" }]) {
      await save(bad).expect(400);
    }
  });

  it("keeps the photo credit unless the picture changes, and records where a new one came from", async () => {
    const image = (body: Record<string, unknown>) => asAdmin("put", `/products/${productId}/image`).send(body);
    let v = (await image({ url: "https://img.example.test/old.jpg", source: "Commons", status: "EXACT" }).expect(200)).body;
    expect(v.product.attribution).toBe("Somebody, CC BY 4.0");
    v = (await image({ url: "https://img.example.test/new.jpg", source: "Our own photo", status: "GENERIC" }).expect(200)).body;
    expect(v.product).toMatchObject({ attribution: "", images: ["https://img.example.test/new.jpg"] });
    expect(v.checks).toContain("IMAGE_PENDING");
    const shop = (await request(app).get(api(`/products/${slug}`)).expect(200)).body;
    expect(shop.specs).toContainEqual({ label: "Picture", value: "Illustrative: not a photo of this exact item" });
    await image({ url: "file:///etc/passwd", source: "nope", status: "EXACT" }).expect(400);
  });

  it("shows the list of checks in the product table, and needs the manage permission", async () => {
    const row = (await asAdmin("get", `/products?q=Priced Laptop`).expect(200)).body.items[0];
    expect(row.checks).toContain("IMAGE_PENDING");
    await request(app).get(api(`/admin/products/${productId}/pricing`)).expect(401);
    await prisma.user.update({ where: { id: adminId }, data: { adminRole: "SUPPORT_AGENT" } });
    await asAdmin("get", `/products/${productId}/pricing`).expect(403);
    await save().expect(403);
    await prisma.user.update({ where: { id: adminId }, data: { adminRole: "SUPER_ADMIN" } });
  });

  it("shows the same dollar price in cedis, converted once, and back again", async () => {
    await prisma.fxRate.create({ data: { base: "USD", quote: "GHS", rateScaled: 1_200_000_000n, source: `test ${stamp}` } });
    await redis.del("fx:USD:GHS");
    const get = async (code: string) => (await request(app).get(api(`/products/${slug}`)).set("X-Currency", code).expect(200)).body.price;
    const cedis = await get("GHS");
    expect(cedis).toMatchObject({ baseMinor: 143_750, baseCurrency: "USD", displayMinor: 1_725_000, displayCurrency: "GHS" });
    expect((await get("GHS")).displayMinor).toBe(1_725_000);
    expect(await get("USD")).toMatchObject({ baseMinor: 143_750, displayMinor: 143_750, displayCurrency: "USD" });
    await prisma.fxRate.deleteMany({ where: { source: `test ${stamp}` } });
    await redis.del("fx:USD:GHS");
  });

  it("carries the cedi view through cart and order, charges dollars, and never recalculates a placed order", async () => {
    await prisma.fxRate.create({ data: { base: "USD", quote: "GHS", rateScaled: 1_200_000_000n, source: `order ${stamp}` } });
    await redis.del("fx:USD:GHS");
    const token = await signUp(`pricing-buyer-${stamp}@lazaada.test`);
    const buyer = (verb: "get" | "post", path: string) => request(app)[verb](api(path)).set({ Authorization: `Bearer ${token}`, "X-Currency": "GHS" });
    const userId = (await buyer("get", "/me").expect(200)).body.id;
    const variant = await prisma.productVariant.findFirstOrThrow({ where: { productId } });
    const cart = (await buyer("post", "/cart/items").send({ productId, variantId: variant.id, qty: 2 }).expect(201)).body;
    expect(cart.subtotal).toMatchObject({ baseMinor: 287_500, displayMinor: 3_450_000, displayCurrency: "GHS" });
    const address = { name: "Sam Carter", phone: "(512) 555-0142", line1: "1 Congress Ave", city: "Austin", region: "TX", postalCode: "78701" };
    const order = (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod" }).expect(201)).body;
    const row = await prisma.order.findFirstOrThrow({ where: { userId } });
    expect(row).toMatchObject({ displayCurrency: "GHS", fxRateScaled: 1_200_000_000n });
    expect(order.total).toMatchObject({ baseMinor: Number(row.totalMinor), displayCurrency: "GHS" });

    await prisma.fxRate.create({ data: { base: "USD", quote: "GHS", rateScaled: 2_000_000_000n, source: `order ${stamp}` } });
    await redis.del("fx:USD:GHS");
    const later = (await buyer("get", "/orders").expect(200)).body;
    expect(JSON.stringify(later)).toContain(JSON.stringify(order.total));

    await prisma.order.deleteMany({ where: { userId } });
    await prisma.address.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.fxRate.deleteMany({ where: { source: `order ${stamp}` } });
    await redis.del("fx:USD:GHS");
  });
});
