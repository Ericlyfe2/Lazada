import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "buyer", "buyer2"].map((n) => `mk-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let shopA: ReturnType<typeof as>;
let shopB: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let buyer2: ReturnType<typeof as>;

let categoryId = "";
const shop = { a: "", b: "" };
const product = { a: { id: "", slug: "" }, b: { id: "", slug: "" } };

const stockOf = async (productId: string) => (await prisma.productVariant.findFirstOrThrow({ where: { productId } })).stock;
const add = (who: ReturnType<typeof as>, productId: string, qty: number) => who("post", "/cart/items").send({ productId, qty });
const order = (who: ReturnType<typeof as>, extra: object = {}) => who("post", "/orders").send({ address, ...extra });

beforeAll(async () => {
  const [a, sa, sb, b, b2] = await Promise.all(emails.map(signUp));
  [admin, shopA, shopB, buyer, buyer2] = [as(a!), as(sa!), as(sb!), as(b!), as(b2!)];
  for (const who of [admin, shopA, shopB, buyer, buyer2]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  categoryId = (await prisma.category.findFirstOrThrow()).id;
});

afterAll(async () => {
  const sellerIds = [shop.a, shop.b].filter(Boolean);
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: { in: sellerIds } } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: sellerIds } } });
  await prisma.seller.deleteMany({ where: { id: { in: sellerIds } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("seller onboarding and permissions", () => {
  it("a shopper applies for a shop, which starts as pending and cannot sell yet", async () => {
    expect((await shopA("get", "/seller/me").expect(200)).body.shop).toBeNull();
    const res = await shopA("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Shop A ${stamp}`, city: "Austin, TX" }).expect(201);
    shop.a = res.body.shop.id;
    expect(res.body.shop.status).toBe("PENDING");
    await shopA("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: "Again", city: "Austin, TX" }).expect(409);
    const blocked = await shopA("get", "/seller/products").expect(403);
    expect(blocked.body.error.code).toBe("SHOP_NOT_APPROVED");
    shop.b = (await shopB("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Shop B ${stamp}`, city: "Denver, CO" }).expect(201)).body.shop.id;
  });

  it("only an admin approves shops", async () => {
    await shopA("patch", `/admin/sellers/${shop.a}`).send({ status: "APPROVED" }).expect(403);
    for (const id of [shop.a, shop.b]) await admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
    const list = await admin("get", "/admin/sellers").expect(200);
    expect(list.body.items.find((s: { id: string }) => s.id === shop.a)).toMatchObject({ status: "APPROVED", ownerEmail: emails[1] });
  });

  it("a seller manages only their own products", async () => {
    for (const [key, who] of [["a", shopA], ["b", shopB]] as const) {
      const res = await who("post", "/seller/products").send({ title: `Mk item ${key} ${stamp}`, categoryId, price: "10.00", stock: 5 }).expect(201);
      product[key] = { id: res.body.id, slug: res.body.slug };
      expect(res.body).toMatchObject({ sellerId: shop[key], stock: 5, price: "10.00" });
    }
    const mine = await shopA("get", "/seller/products").expect(200);
    expect(mine.body.items.map((p: { id: string }) => p.id)).toEqual([product.a.id]);
    await shopA("patch", `/seller/products/${product.b.id}`).send({ price: "1.00" }).expect(404);
    const own = await shopA("patch", `/seller/products/${product.a.id}`).send({ stock: 8, sellerId: shop.b }).expect(200);
    expect(own.body).toMatchObject({ stock: 8, sellerId: shop.a });
  });

  it("suspending a shop hides its products and blocks buying them", async () => {
    await admin("patch", `/admin/sellers/${shop.b}`).send({ status: "SUSPENDED" }).expect(200);
    await request(app).get(`/api/v1/products/${product.b.slug}`).expect(404);
    const feed = await request(app).get(`/api/v1/products?seller=${encodeURIComponent((await prisma.seller.findUniqueOrThrow({ where: { id: shop.b } })).slug)}`).expect(200);
    expect(feed.body.items).toEqual([]);
    await add(buyer, product.b.id, 1).expect(404);
    const { slug } = await prisma.seller.findUniqueOrThrow({ where: { id: shop.b } });
    await request(app).get(`/api/v1/sellers/${slug}`).expect(404);
    await admin("patch", `/admin/sellers/${shop.b}`).send({ status: "APPROVED" }).expect(200);
  });
});

describe("inventory and order integrity", () => {
  it("refuses to put more in the cart than is in stock", async () => {
    const res = await add(buyer, product.a.id, 9).expect(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_STOCK");
    const cart = await add(buyer, product.a.id, 2).expect(201);
    await add(buyer, product.a.id, 7).expect(409);
    await buyer("patch", `/cart/items/${cart.body.groups[0].items[0].id}`).send({ qty: 99 }).expect(409);
  });

  it("an order reduces stock, records a payment and opens one shipment per seller", async () => {
    await add(buyer, product.b.id, 1).expect(201);
    const res = await order(buyer, { paymentMethod: "momo" }).expect(201);
    expect(await stockOf(product.a.id)).toBe(6);
    expect(await stockOf(product.b.id)).toBe(4);
    expect(res.body.payment).toMatchObject({ method: "MOMO", status: "PENDING" });
    expect(res.body.payment.amount.baseMinor).toBe(res.body.total.baseMinor);
    expect(res.body.shipments.map((s: { status: string }) => s.status)).toEqual(["PROCESSING", "PROCESSING"]);
  });

  it("does not oversell when stock ran out after it was added to the cart", async () => {
    await add(buyer, product.a.id, 6).expect(201);
    await add(buyer2, product.a.id, 1).expect(201);
    const results = await Promise.all([order(buyer), order(buyer2)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect(await stockOf(product.a.id)).toBeGreaterThanOrEqual(0);
  });

  it("a shopper can cancel before anything ships, once, and stock comes back", async () => {
    await shopA("patch", `/seller/products/${product.a.id}`).send({ stock: 5 }).expect(200);
    await buyer("get", "/cart").expect(200);
    await prisma.cartItem.deleteMany({ where: { cart: { user: { email: { in: emails } } } } });
    await add(buyer, product.a.id, 3).expect(201);
    const placed = await order(buyer).expect(201);
    expect(await stockOf(product.a.id)).toBe(2);
    const cancelled = await buyer("post", `/orders/${placed.body.id}/cancel`).expect(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(cancelled.body.payment.status).toBe("VOID");
    expect(await stockOf(product.a.id)).toBe(5);
    await buyer("post", `/orders/${placed.body.id}/cancel`).expect(409);
    expect(await stockOf(product.a.id)).toBe(5);
    await buyer2("post", `/orders/${placed.body.id}/cancel`).expect(404);
  });

  it("each seller fulfils only their own shipment and the order status follows", async () => {
    await add(buyer, product.a.id, 1).expect(201);
    await add(buyer, product.b.id, 1).expect(201);
    const placed = await order(buyer).expect(201);
    const mine = async (who: ReturnType<typeof as>) =>
      (await who("get", "/seller/orders").expect(200)).body.items.find((s: { orderId: string }) => s.orderId === placed.body.id);
    const a = await mine(shopA);
    const b = await mine(shopB);
    expect(a.items).toHaveLength(1);
    expect(a.address).toMatchObject({ city: "Austin", region: "TX", postalCode: "78701", line2: null });

    await shopB("patch", `/seller/orders/${a.id}`).send({ status: "SHIPPED" }).expect(404);
    await shopA("patch", `/seller/orders/${a.id}`).send({ status: "DELIVERED" }).expect(409); // must ship first
    await shopA("patch", `/seller/orders/${a.id}`).send({ status: "SHIPPED" }).expect(200);
    expect((await buyer("get", `/orders/${placed.body.id}`)).body.status).toBe("PROCESSING");
    await buyer("post", `/orders/${placed.body.id}/cancel`).expect(409); // too late once something shipped

    const stockB = await stockOf(product.b.id);
    await shopB("patch", `/seller/orders/${b.id}`).send({ status: "CANCELLED" }).expect(200);
    expect(await stockOf(product.b.id)).toBe(stockB + 1);
    const now = (await buyer("get", `/orders/${placed.body.id}`)).body;
    expect(now.status).toBe("SHIPPED");
    expect(now.payment.amount.baseMinor).toBe(now.total.baseMinor - 1000);
  });
});

describe("admin operations", () => {
  it("lists orders, records payment and updates shipments", async () => {
    const list = await admin("get", "/admin/orders?status=SHIPPED").expect(200);
    const row = list.body.items.find((o: { email: string }) => o.email === emails[3]);
    await admin("patch", `/admin/orders/${row.id}/payment`).send({ status: "REFUNDED", reference: "MOMO-0" }).expect(409); // not paid yet
    const paid = await admin("patch", `/admin/orders/${row.id}/payment`).send({ status: "PAID", reference: `MOMO-${stamp}` }).expect(200);
    expect(paid.body.payment).toMatchObject({ status: "PAID", reference: `MOMO-${stamp}` });
    const shipped = row.shipments.find((s: { status: string }) => s.status === "SHIPPED");
    const done = await admin("patch", `/admin/shipments/${shipped.id}`).send({ status: "DELIVERED" }).expect(200);
    expect(done.body.status).toBe("DELIVERED");
    await buyer("get", "/admin/orders").expect(403);
  });

  it("shows an overview with the work waiting", async () => {
    const res = await admin("get", "/admin/overview").expect(200);
    expect(res.body.orders.DELIVERED).toBeGreaterThan(0);
    expect(res.body).toMatchObject({ pendingSellers: expect.any(Number), lowStock: expect.any(Number), users: expect.any(Number) });
    expect(res.body.money.collected).toMatch(/^\d+\.\d{2}$/);
  });

  it("manages admins but not your own role", async () => {
    const users = await admin("get", `/admin/users?q=mk-buyer-${stamp}`).expect(200);
    expect(users.body.items).toHaveLength(1);
    await admin("patch", `/admin/users/${users.body.items[0].id}`).send({ isAdmin: true, role: "SUPPORT_AGENT" }).expect(200);
    await admin("patch", `/admin/users/${users.body.items[0].id}`).send({ isAdmin: false }).expect(200);
    const me = (await admin("get", "/me")).body.id;
    await admin("patch", `/admin/users/${me}`).send({ isAdmin: false }).expect(409);
  });

  it("sets stock on a product", async () => {
    const res = await admin("patch", `/admin/products/${product.a.id}`).send({ stock: 42 }).expect(200);
    expect(res.body.stock).toBe(42);
    expect(await stockOf(product.a.id)).toBe(42);
  });
});

// Runs after the orders above: the buyer has product a delivered, and product b only in cancelled or undelivered shipments.
describe("reviews", () => {
  const review = (who: ReturnType<typeof as>, productId: string) => who("post", "/reviews").send({ productId, rating: 5, body: "Good" });

  it("refuses a review from someone who has not had the product delivered", async () => {
    expect((await review(buyer2, product.a.id).expect(403)).body.error.code).toBe("NOT_PURCHASED");
    expect((await review(buyer, product.b.id).expect(403)).body.error.code).toBe("NOT_PURCHASED");
    expect(await prisma.review.count({ where: { productId: { in: [product.a.id, product.b.id] } } })).toBe(0);
  });

  it("accepts one review from a buyer whose item was delivered", async () => {
    await review(buyer, product.a.id).expect(201);
    expect((await review(buyer, product.a.id).expect(409)).body.error.code).toBe("REVIEW_EXISTS");
  });

  it("answers 404 for a product that does not exist", async () => {
    expect((await review(buyer, "00000000-0000-0000-0000-000000000000").expect(404)).body.error.code).toBe("PRODUCT_NOT_FOUND");
  });
});
