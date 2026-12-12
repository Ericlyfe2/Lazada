import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const emails = ["admin", "seller", "support", "shops"].map((n) => `sd-${n}-${stamp}@lazaada.test`);
let tokens: string[] = [];
const as = (i: number) => (verb: "get" | "post" | "patch" | "put", path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${tokens[i]}`);
const admin = as(0), seller = as(1), support = as(2), shops = as(3);
let sellerId = "";
let productId = "";

beforeAll(async () => {
  tokens = await Promise.all(emails.map(signUp));
  for (const who of [admin, seller, support, shops]) await who("get", "/me").expect(200);
  for (const [i, adminRole] of [[0, "SUPER_ADMIN"], [2, "MARKETING_MANAGER"], [3, "SHOP_MANAGER"]] as const) {
    await prisma.user.update({ where: { email: emails[i]! }, data: { isAdmin: true, adminRole } });
  }
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Detail ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  productId = (await seller("post", "/seller/products").send({ title: `Detail item ${stamp}`, categoryId, price: "40.00", stock: 5 }).expect(201)).body.id;
});

afterAll(async () => {
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: (await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } })).map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const detail = async (who = admin) => (await who("get", `/admin/sellers/${sellerId}`).expect(200)).body;

describe("audit entries", () => {
  it("keep the role, the record and what it was before", async () => {
    await admin("patch", `/admin/products/${productId}`).send({ price: "45.00" }).expect(200);
    const row = await prisma.adminAction.findFirstOrThrow({ where: { action: `PATCH /products/${productId}` } });
    expect(row).toMatchObject({ actorRole: "SUPER_ADMIN", entityType: "products", entityId: productId, before: { price: "40.00" } });
  });

  it("use the shop as the record for a shop's commission", async () => {
    await admin("put", `/admin/commission/sellers/${sellerId}`).send({ percent: 7.5 }).expect(200);
    const row = await prisma.adminAction.findFirstOrThrow({ where: { action: `PUT /commission/sellers/${sellerId}` } });
    expect(row).toMatchObject({ entityType: "sellers", entityId: sellerId, before: { percent: null } });
  });
});

describe("shop detail", () => {
  it("shows the shop, its numbers, its money and its history", async () => {
    const body = await detail();
    expect(body.shop).toMatchObject({ id: sellerId, status: "APPROVED" });
    expect(body).toMatchObject({ commissionPercent: 7.5, products: { ACTIVE: 1 }, orders: 0, money: { owed: "0.00", waiting: "0.00" } });
    expect(body.history.at(-1)).toMatchObject({ action: `PATCH /sellers/${sellerId}`, role: "SUPER_ADMIN", before: { status: "PENDING" } });
  });

  it("leaves out money and history from roles that may not see them", async () => {
    expect(await detail(shops)).toMatchObject({ money: null, history: null });
    await support("get", `/admin/sellers/${sellerId}`).expect(403);
  });

  it("says when there is no such shop", async () => {
    await admin("get", "/admin/sellers/00000000-0000-0000-0000-000000000000").expect(404);
  });
});
