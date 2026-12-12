import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { commissionOn } from "../src/modules/payouts/service.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "buyer"].map((n) => `po-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let shopA: ReturnType<typeof as>;
let shopB: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
const shop = { a: "", b: "" };
const product = { a: "", b: "" };

beforeAll(async () => {
  [admin, shopA, shopB, buyer] = (await Promise.all(emails.map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, shopA, shopB, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [key, who] of [["a", shopA], ["b", shopB]] as const) {
    shop[key] = (await who("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Pay ${key} ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
    await admin("patch", `/admin/sellers/${shop[key]}`).send({ status: "APPROVED" }).expect(200);
    product[key] = (await who("post", "/seller/products").send({ title: `Pay item ${key} ${stamp}`, categoryId, price: "10.00", stock: 20 }).expect(201)).body.id;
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

/** Orders `qty` of shop a's product, delivers it and optionally records the customer's payment. */
async function delivered(qty: number, paid = true) {
  await buyer("post", "/cart/items").send({ productId: product.a, qty }).expect(201);
  const orderId: string = (await buyer("post", "/orders").send({ address }).expect(201)).body.id;
  const shipment = await prisma.shipment.findFirstOrThrow({ where: { orderId, sellerId: shop.a } });
  for (const status of ["SHIPPED", "DELIVERED"]) await shopA("patch", `/seller/orders/${shipment.id}`).send({ status }).expect(200);
  if (paid) await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `PO-${orderId}` }).expect(200);
  return { orderId, shipmentId: shipment.id };
}
const earnings = async (who: ReturnType<typeof as>) => (await who("get", "/seller/earnings").expect(200)).body;
const pay = (amount: string, reference = "MOMO-1") => admin("post", "/admin/payouts").send({ sellerId: shop.a, amount, reference });

describe("commission and payouts", () => {
  let first: { orderId: string; shipmentId: string };

  it("takes 10%, rounded to the nearest pesewa", () => {
    expect([commissionOn(1000n), commissionOn(1005n), commissionOn(1004n)]).toEqual([100n, 101n, 100n]);
  });

  it("money is due only once delivered and paid by the customer", async () => {
    first = await delivered(2); // GH₵20 items, GH₵2 commission
    await delivered(1, false);
    expect(await earnings(shopA)).toMatchObject({ due: "18.00", waiting: "9.00", deductions: "0.00", owed: "18.00", paid: "0.00" });
    const row = (await admin("get", "/admin/payouts").expect(200)).body.items.find((r: { sellerId: string }) => r.sellerId === shop.a);
    expect(row).toMatchObject({ owed: "18.00" });
  });

  it("records one payout, only for the exact amount, with a reference, by an admin", async () => {
    await shopA("post", "/admin/payouts").send({ sellerId: shop.a, amount: "18.00", reference: "x" }).expect(403);
    await pay("18.00", " ").expect(400);
    expect((await pay("17.00").expect(409)).body.error.code).toBe("AMOUNT_CHANGED");
    const results = await Promise.all([pay("18.00"), pay("18.00")]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.payout.count({ where: { sellerId: shop.a } })).toBe(1);
    expect(await earnings(shopA)).toMatchObject({ due: "0.00", owed: "0.00", paid: "18.00" });
  });

  it("a shop sees only its own money", async () => {
    expect(await earnings(shopB)).toMatchObject({ due: "0.00", waiting: "0.00", paid: "0.00", payouts: [] });
  });

  it("deducts a return after payout once, carrying the balance until sales cover it", async () => {
    await shopA("patch", `/seller/orders/${first.shipmentId}`).send({ status: "RETURNED" }).expect(200);
    expect(await earnings(shopA)).toMatchObject({ deductions: "18.00", owed: "-18.00" });
    await delivered(1); // 9.00 due, still short
    expect((await pay("0.00").expect(409)).body.error.code).toBe("NOTHING_DUE");
    await delivered(2); // 18.00 more: 27.00 due less 18.00
    await pay("9.00", "MOMO-2").expect(201);
    expect(await earnings(shopA)).toMatchObject({ due: "0.00", deductions: "0.00", owed: "0.00", paid: "27.00" });
  });

  it("never pays out a refunded order", async () => {
    const { orderId } = await delivered(1);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "REFUNDED", reference: `PO-BACK-${orderId}` }).expect(200);
    expect(await earnings(shopA)).toMatchObject({ due: "0.00", owed: "0.00" });
  });
});
