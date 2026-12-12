import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const emails = ["admin", "applicant", "other"].map((n) => `on-${n}-${stamp}@lazaada.test`);
const as = (token: string) => (verb: "get" | "post" | "patch", path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let applicant: ReturnType<typeof as>;
let shopId = "";
let categoryId = "";
const made: string[] = [];
const application = { name: `On ${stamp}`, city: "Accra", contactName: "Ama Mensah", phone: "(555) 234-5678", description: "Handmade bags" };

beforeAll(async () => {
  const [a, b, c] = (await Promise.all(emails.map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  [admin, applicant] = [a, b];
  for (const who of [a, b, c]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  categoryId = (await prisma.category.findFirstOrThrow()).id;
});

afterAll(async () => {
  await prisma.product.deleteMany({ where: { sellerId: { in: made } } });
  await prisma.seller.deleteMany({ where: { id: { in: made } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const setStatus = (status: string, reason?: string) => admin("patch", `/admin/sellers/${shopId}`).send({ status, ...(reason ? { reason } : {}) });
const myShop = async () => (await applicant("get", "/seller/me").expect(200)).body.shop;

describe("shop onboarding", () => {
  it("needs a contact name, phone and description", async () => {
    await applicant("post", "/seller/apply").send({ name: "Bare", city: "Accra" }).expect(400);
  });

  it("shows the admin what was applied", async () => {
    shopId = (await applicant("post", "/seller/apply").send({ ...application, returnPolicy: "7 days" }).expect(201)).body.shop.id;
    made.push(shopId);
    const row = (await admin("get", "/admin/sellers").expect(200)).body.items.find((s: { id: string }) => s.id === shopId);
    expect(row).toMatchObject({ contactName: "Ama Mensah", phone: "(555) 234-5678", description: "Handmade bags", returnPolicy: "7 days", ownerEmail: emails[1] });
  });

  it("is rejected only with a reason, which the applicant sees and can answer by applying again", async () => {
    await setStatus("REJECTED").expect(400);
    await setStatus("REJECTED", "Phone does not answer").expect(200);
    expect(await myShop()).toMatchObject({ status: "REJECTED", statusReason: "Phone does not answer" });
    await applicant("post", "/seller/apply").send({ ...application, phone: "(555) 987-6543" }).expect(201);
    expect(await myShop()).toMatchObject({ id: shopId, status: "PENDING", statusReason: null });
  });

  it("only moves between statuses that make sense", async () => {
    expect((await setStatus("SUSPENDED").expect(409)).body.error.code).toBe("STATUS_NOT_ALLOWED");
    await setStatus("APPROVED").expect(200);
    await setStatus("PENDING").expect(409);
  });

  it("lets a suspended shop finish orders and see money, but not sell", async () => {
    const product = (await applicant("post", "/seller/products").send({ title: `On item ${stamp}`, categoryId, price: "5.00", stock: 3 }).expect(201)).body.id;
    await setStatus("SUSPENDED", "Late deliveries").expect(200);
    expect(await myShop()).toMatchObject({ status: "SUSPENDED", statusReason: "Late deliveries" });
    await applicant("get", "/seller/orders").expect(200);
    await applicant("get", "/seller/earnings").expect(200);
    await applicant("get", "/seller/products").expect(200);
    await applicant("post", "/seller/products").send({ title: "No", categoryId, price: "1.00", stock: 1 }).expect(403);
    await applicant("patch", `/seller/products/${product}`).send({ price: "1.00" }).expect(403);
    await applicant("post", "/seller/apply").send(application).expect(409);
  });

  it("lets an admin create a shop only for a real account without one", async () => {
    const create = (ownerEmail?: string) => admin("post", "/admin/sellers").send({ name: `Direct ${stamp}`, city: "Tema", ...(ownerEmail ? { ownerEmail } : {}) });
    await create().expect(400);
    expect((await create("nobody@lazaada.test").expect(404)).body.error.code).toBe("USER_NOT_FOUND");
    expect((await create(emails[1]).expect(409)).body.error.code).toBe("SHOP_EXISTS");
    const done = await create(emails[2]).expect(201);
    made.push(done.body.id);
    expect(done.body).toMatchObject({ status: "APPROVED", ownerEmail: emails[2] });
  });
});
