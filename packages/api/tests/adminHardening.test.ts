import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "buyer", "marketing"].map((n) => `hd-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
type Caller = ReturnType<typeof as>;
let admin: Caller, shopA: Caller, shopB: Caller, buyer: Caller, marketing: Caller;
const shop = { a: "", b: "" };
const product = { a: "", b: "" };

beforeAll(async () => {
  [admin, shopA, shopB, buyer, marketing] = (await Promise.all(emails.map(signUp))).map(as) as [Caller, Caller, Caller, Caller, Caller];
  for (const who of [admin, shopA, shopB, buyer, marketing]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { email: emails[4]! }, data: { isAdmin: true, adminRole: "MARKETING_MANAGER" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [key, who] of [["a", shopA], ["b", shopB]] as const) {
    shop[key] = (await who("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Hard ${key} ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
    await admin("patch", `/admin/sellers/${shop[key]}`).send({ status: "APPROVED" }).expect(200);
    product[key] = (await who("post", "/seller/products").send({ title: `Hard item ${key} ${stamp}`, categoryId, price: "10.00", stock: 20 }).expect(201)).body.id;
  }
});

afterAll(async () => {
  const ids = [shop.a, shop.b].filter(Boolean);
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: ids } } });
  await prisma.seller.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

async function order(key: "a" | "b") {
  await buyer("post", "/cart/items").send({ productId: product[key], qty: 1 }).expect(201);
  const orderId: string = (await buyer("post", "/orders").send({ address }).expect(201)).body.id;
  const shipment = await prisma.shipment.findFirstOrThrow({ where: { orderId } });
  return { orderId, shipmentId: shipment.id };
}
const markPaid = (orderId: string) => admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `HD-${orderId}` }).expect(200);

describe("payout references", () => {
  it("will not use one transfer reference for two payouts", async () => {
    for (const [key, who] of [["a", shopA], ["b", shopB]] as const) {
      const o = await order(key);
      for (const status of ["SHIPPED", "DELIVERED"]) await who("patch", `/seller/orders/${o.shipmentId}`).send({ status }).expect(200);
      await markPaid(o.orderId);
    }
    const reference = `TRANSFER-${stamp}`;
    await admin("post", "/admin/payouts").send({ sellerId: shop.a, amount: "9.00", reference }).expect(201);
    const again = await admin("post", "/admin/payouts").send({ sellerId: shop.b, amount: "9.00", reference }).expect(409);
    expect(again.body.error.code).toBe("REFERENCE_USED");
    expect(await prisma.payout.count({ where: { sellerId: shop.b } })).toBe(0);
  });
});

describe("refunded orders", () => {
  it("cannot be sent once the whole payment has gone back", async () => {
    const o = await order("a");
    await markPaid(o.orderId);
    await admin("patch", `/admin/orders/${o.orderId}/payment`).send({ status: "REFUNDED", reference: `HD-BACK-${o.orderId}` }).expect(200);
    const refused = await shopA("patch", `/seller/orders/${o.shipmentId}`).send({ status: "SHIPPED" }).expect(409);
    expect(refused.body.error.code).toBe("STATUS_NOT_ALLOWED");
    // the refund itself cancelled the parcel that was never sent, so nobody has to
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id: o.shipmentId } })).status).toBe("CANCELLED");
  });
});

describe("bad requests", () => {
  it("answers broken JSON with 400, not a server error", async () => {
    const res = await admin("post", "/admin/categories").set("Content-Type", "application/json").send("{nope").expect(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
  });

  it("refuses an impossible page number", async () => {
    await admin("get", "/admin/orders?page=1e30").expect(400);
  });
});

describe("seller names for product staff", () => {
  it("gives a role without shop access the names and nothing else", async () => {
    await marketing("get", "/admin/sellers").expect(403);
    const res = await marketing("get", "/admin/products/sellers").expect(200);
    const mine = res.body.items.find((s: { id: string }) => s.id === shop.a);
    expect(mine).toEqual({ id: shop.a, name: `Hard a ${stamp}` });
  });
});
