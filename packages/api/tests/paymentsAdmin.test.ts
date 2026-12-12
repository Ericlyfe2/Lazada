import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "seller", "buyer", "finance", "support"].map((n) => `pay-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let finance: ReturnType<typeof as>;
let support: ReturnType<typeof as>;
let sellerId = "";
let categoryId = "";
let orderId = "";
let reference = "";

beforeAll(async () => {
  [admin, seller, buyer, finance, support] = (await Promise.all(emails.map(signUp))).map(as) as [
    typeof admin, typeof admin, typeof admin, typeof admin, typeof admin,
  ];
  for (const who of [admin, seller, buyer, finance, support]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { email: emails[3]! }, data: { isAdmin: true, adminRole: "FINANCE_MANAGER" } });
  await prisma.user.update({ where: { email: emails[4]! }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });

  categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Pay ${stamp}`, city: "Austin, TX" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);

  const productId = (await seller("post", "/seller/products").send({ title: `Pay item ${stamp}`, categoryId, price: "40.00", stock: 5 }).expect(201)).body.id;
  await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  orderId = (await buyer("post", "/orders").send({ address }).expect(201)).body.id;
  reference = `PAY-REF-${stamp}`;
  await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference }).expect(200);
});

afterAll(async () => {
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: (await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } })).map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

/** Every query is scoped to this test's reference so a shared database cannot change the totals. */
const list = (query = "") => admin("get", `/admin/payments?q=${encodeURIComponent(reference)}&${query}`);

describe("admin payments", () => {
  it("lists a payment with the customer, amount and unverified state", async () => {
    const res = await list().expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items[0]).toMatchObject({
      orderId, customer: emails[2], method: "COD", status: "PAID", amount: "45.99", reference, verified: false,
    });
    expect(res.body.items[0].paidAt).not.toBeNull();
  });

  it("separates hand-recorded payments from provider-verified ones", async () => {
    expect((await list("verification=manual").expect(200)).body.total).toBe(1);
    expect((await list("verification=verified").expect(200)).body.total).toBe(0);
    expect((await list("verification=unverified").expect(200)).body.total).toBe(1);
  });

  it("filters by status and method, and finds the customer by email", async () => {
    expect((await list("status=PAID").expect(200)).body.total).toBe(1);
    expect((await list("status=PENDING").expect(200)).body.total).toBe(0);
    expect((await list("method=COD").expect(200)).body.total).toBe(1);
    expect((await list("method=MOMO").expect(200)).body.total).toBe(0);
    expect((await admin("get", `/admin/payments?q=${encodeURIComponent(emails[2]!)}`).expect(200)).body.total).toBe(1);
  });

  it("paginates on the server", async () => {
    const second = await list("take=1&page=2").expect(200);
    expect(second.body).toMatchObject({ total: 1, page: 2, take: 1, items: [] });
  });

  it("returns the append-only history with the admin who recorded it", async () => {
    const res = await admin("get", `/admin/payments/${orderId}`).expect(200);
    expect(res.body.payment).toMatchObject({ orderId, status: "PAID", verified: false });
    expect(res.body.events).toHaveLength(1);
    expect(res.body.events[0]).toMatchObject({ status: "PAID", source: "MANUAL", reference, recordedBy: emails[0] });
  });

  it("allows finance to read and refuses support", async () => {
    await finance("get", "/admin/payments").expect(200);
    const refused = await support("get", "/admin/payments").expect(403);
    expect(refused.body.error.code).toBe("FORBIDDEN_PERMISSION");
    await buyer("get", "/admin/payments").expect(403);
  });

  it("rejects an unknown filter instead of ignoring it", async () => {
    await admin("get", "/admin/payments?status=NOPE").expect(400);
  });

  it("404s for an order with no payment", async () => {
    await admin("get", "/admin/payments/00000000-0000-0000-0000-000000000000").expect(404);
  });
});

describe("admin overview", () => {
  it("shows money and recent changes to roles allowed to see them", async () => {
    const { body } = await admin("get", "/admin/overview").expect(200);
    for (const key of ["collected", "verified", "sales", "commission", "owedToShops", "toRefund", "refunded"]) {
      expect(body.money[key], key).toMatch(/^\d+\.\d{2}$/);
    }
    expect(Number(body.money.collected)).toBeGreaterThanOrEqual(45.99);
    expect(body.approvedShops).toBeGreaterThan(0);
    expect(body.activity.length).toBeGreaterThan(0);
    expect(body.activity.length).toBeLessThanOrEqual(5);
  });

  it("withholds money and activity from other staff", async () => {
    const { body } = await support("get", "/admin/overview").expect(200);
    expect(body).toMatchObject({ money: null, activity: null });
    expect(body).not.toHaveProperty("paidTotal");
  });
});
