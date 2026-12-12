import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "seller", "buyer"].map((n) => `page-${n}-${stamp}@lazaada.test`);

let tokens: string[] = [];
let sellerId = "";
const orderIds: string[] = [];
const as = (i: number) => (verb: "get" | "post" | "patch", path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${tokens[i]}`);
const admin = as(0);
const seller = as(1);
const buyer = as(2);

beforeAll(async () => {
  tokens = await Promise.all(emails.map(signUp));
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Page ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  for (let i = 0; i < 3; i++) {
    const productId = (await seller("post", "/seller/products").send({ title: `Paged ${stamp} item ${i}`, categoryId, price: "10.00", stock: 5 }).expect(201)).body.id;
    await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
    orderIds.push((await buyer("post", "/orders").send({ address }).expect(201)).body.id);
  }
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

describe("admin list paging", () => {
  // every query is scoped to this run, so other rows in the database cannot change the totals
  it.each([
    ["orders", `page-buyer-${stamp}`, 3],
    ["products", `Paged ${stamp}`, 3],
    ["users", `${stamp}@lazaada.test`, 3],
  ])("pages %s and reports the total", async (path, q, total) => {
    const get = async (page: number) => (await admin("get", `/admin/${path}?q=${encodeURIComponent(q)}&take=2&page=${page}`).expect(200)).body;
    const first = await get(1);
    const second = await get(2);
    expect(first).toMatchObject({ total, page: 1, take: 2 });
    expect(first.items).toHaveLength(2);
    expect(second.items).toHaveLength(total - 2);
    expect(new Set([...first.items, ...second.items].map((r: { id: string }) => r.id)).size).toBe(total);
  });

  it("finds an order by its id", async () => {
    const res = await admin("get", `/admin/orders?q=${orderIds[1]}`).expect(200);
    expect(res.body.items.map((o: { id: string }) => o.id)).toEqual([orderIds[1]]);
  });

  it("refuses a page size above the limit", async () => {
    await admin("get", "/admin/orders?take=5000").expect(400);
  });
});
