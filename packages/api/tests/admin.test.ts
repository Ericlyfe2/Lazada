import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { clearRateCache } from "../src/modules/currency/service.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const adminEmail = `admin-${stamp}@lazaada.test`;
const shopperEmail = `shopper-${stamp}@lazaada.test`;
let adminToken = "";
let shopperToken = "";
let categoryId = "";
let sellerId = "";
const created = { products: [] as string[], categories: [] as string[], sellers: [] as string[] };
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  adminToken = await signUp(adminEmail);
  shopperToken = await signUp(shopperEmail);
  await request(app).get("/api/v1/me").set(auth(adminToken)).expect(200); // creates the account
  await prisma.user.update({ where: { email: adminEmail }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const cat = await request(app).post("/api/v1/admin/categories").set(auth(adminToken)).send({ name: `Test Cat ${stamp}` }).expect(201);
  categoryId = cat.body.id;
  created.categories.push(categoryId);
  const ownerEmail = `owner-${stamp}@lazaada.test`;
  await request(app).get("/api/v1/me").set(auth(await signUp(ownerEmail))).expect(200);
  const seller = await request(app).post("/api/v1/admin/sellers").set(auth(adminToken)).send({ name: `Test Seller ${stamp}`, city: "Accra", isMall: true, ownerEmail }).expect(201);
  sellerId = seller.body.id;
  created.sellers.push(sellerId);
});

afterAll(async () => {
  await prisma.fxRate.deleteMany({ where: { source: "admin", rateScaled: 77_777_000n } });
  await clearRateCache("USD");
  await prisma.productVariant.deleteMany({ where: { productId: { in: created.products } } });
  await prisma.productImage.deleteMany({ where: { productId: { in: created.products } } });
  await prisma.product.deleteMany({ where: { id: { in: created.products } } });
  await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
  await prisma.seller.deleteMany({ where: { id: { in: created.sellers } } });
  await prisma.user.deleteMany({ where: { email: { in: [adminEmail, shopperEmail] } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("admin access control", () => {
  it("rejects anonymous with 401 and non-admins with 403", async () => {
    await request(app).get("/api/v1/admin/products").expect(401);
    const res = await request(app).get("/api/v1/admin/products").set(auth(shopperToken)).expect(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    await request(app).post("/api/v1/admin/fx-rates").set(auth(shopperToken)).send({ quote: "USD", rate: "0.1" }).expect(403);
  });
});

describe("admin products", () => {
  let id = "";
  let slug = "";
  it("creates a product from an exact decimal price", async () => {
    const res = await request(app).post("/api/v1/admin/products").set(auth(adminToken))
      .send({ title: `Admin Test Item ${stamp}`, categoryId, sellerId, price: "45.50", compareAt: "60.00", freeShipping: true }).expect(201);
    id = res.body.id;
    slug = res.body.slug;
    created.products.push(id);
    expect(res.body.price).toBe("45.50");
    expect(res.body.compareAt).toBe("60.00");
  });
  it("shows up on the storefront in US dollars, as a LazMall seller item", async () => {
    const usd = await request(app).get(`/api/v1/products/${slug}`).expect(200);
    expect(usd.body.price.baseMinor).toBe(4550);
    expect(usd.body.price.formatted).toBe("$45.50");
    const gbp = await request(app).get(`/api/v1/products/${slug}`).set("X-Currency", "GBP").expect(200); // an old tab: still dollars
    expect(gbp.body.price.formatted).toBe("$45.50");
    expect(gbp.body.seller.isMall).toBe(true);
    expect(gbp.body.variants).toHaveLength(1);
  });
  it("edits price inline and the storefront reflects it", async () => {
    const res = await request(app).patch(`/api/v1/admin/products/${id}`).set(auth(adminToken)).send({ price: "99.99", compareAt: null }).expect(200);
    expect(res.body.price).toBe("99.99");
    expect(res.body.compareAt).toBeNull();
    const shown = await request(app).get(`/api/v1/products/${slug}`).expect(200);
    expect(shown.body.price.baseMinor).toBe(9999);
    expect(shown.body.price.formatted).toBe("$99.99");
    expect(shown.body.compareAt).toBeNull();
  });
  it("rejects prices with more than 2 decimals or negatives", async () => {
    await request(app).patch(`/api/v1/admin/products/${id}`).set(auth(adminToken)).send({ price: "1.999" }).expect(400);
    await request(app).patch(`/api/v1/admin/products/${id}`).set(auth(adminToken)).send({ price: "-5" }).expect(400);
  });
  it("archiving hides the product from the storefront", async () => {
    await request(app).patch(`/api/v1/admin/products/${id}`).set(auth(adminToken)).send({ status: "ARCHIVED" }).expect(200);
    await request(app).get(`/api/v1/products/${slug}`).expect(404);
  });
  it("404s on an unknown product id", async () => {
    await request(app).patch("/api/v1/admin/products/00000000-0000-4000-8000-000000000000").set(auth(adminToken)).send({ title: "Nope" }).expect(404);
  });
});

describe("admin categories and sellers", () => {
  it("refuses to delete a category that still has products, allows an empty one", async () => {
    const full = await request(app).delete(`/api/v1/admin/categories/${categoryId}`).set(auth(adminToken)).expect(409);
    expect(full.body.error.code).toBe("CATEGORY_NOT_EMPTY");
    const empty = await request(app).post("/api/v1/admin/categories").set(auth(adminToken)).send({ name: `Empty ${stamp}` }).expect(201);
    await request(app).delete(`/api/v1/admin/categories/${empty.body.id}`).set(auth(adminToken)).expect(204);
  });
  it("rejects duplicate slugs", async () => {
    const list = await request(app).get("/api/v1/admin/categories").set(auth(adminToken)).expect(200);
    const other = list.body.items.find((c: { id: string }) => c.id !== categoryId);
    const res = await request(app).patch(`/api/v1/admin/categories/${categoryId}`).set(auth(adminToken)).send({ slug: other.slug }).expect(409);
    expect(res.body.error.code).toBe("SLUG_TAKEN");
  });
  it("edits a seller inline", async () => {
    const res = await request(app).patch(`/api/v1/admin/sellers/${sellerId}`).set(auth(adminToken)).send({ isMall: false, city: "Denver, CO" }).expect(200);
    expect(res.body.isMall).toBe(false);
    expect(res.body.city).toBe("Denver, CO");
  });
});

describe("admin FX rates are an append-only ledger", () => {
  it("appends a new row and the storefront uses it immediately", async () => {
    const before = await prisma.fxRate.count({ where: { quote: "GBP" } });
    await request(app).post("/api/v1/admin/fx-rates").set(auth(adminToken)).send({ quote: "GBP", rate: "0.77777" }).expect(201);
    expect(await prisma.fxRate.count({ where: { quote: "GBP" } })).toBe(before + 1);
    // the rate feeds supplier pricing (pounds into dollars); the storefront itself stays in dollars at a rate of 1
    const res = await request(app).get("/api/v1/products?limit=1").expect(200);
    expect(res.body.items[0].price.rate).toBe("1.0");
    const ledger = await request(app).get("/api/v1/admin/fx-rates").set(auth(adminToken)).expect(200);
    expect(ledger.body.items[0].source).toBe("admin");
  });
  it("rejects USD as a quote (it is the base) and malformed rates", async () => {
    await request(app).post("/api/v1/admin/fx-rates").set(auth(adminToken)).send({ quote: "USD", rate: "1" }).expect(400);
    await request(app).post("/api/v1/admin/fx-rates").set(auth(adminToken)).send({ quote: "GBP", rate: "abc" }).expect(400);
  });
});
