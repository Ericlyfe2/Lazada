import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "buyer"].map((n) => `rf-${n}-${stamp}@lazaada.test`);
const as = (token: string) => (verb: "get" | "post" | "patch", path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let shopA: ReturnType<typeof as>;
let shopB: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
const shop: string[] = [];
const product: string[] = [];

beforeAll(async () => {
  [admin, shopA, shopB, buyer] = (await Promise.all(emails.map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, shopA, shopB, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [i, who] of [shopA, shopB].entries()) {
    const id = (await who("post", "/seller/apply").send({ name: `Rf ${i} ${stamp}`, city: "Austin, TX", contactName: "Ama", phone: "(555) 234-5678", description: "Bags" }).expect(201)).body.shop.id;
    shop.push(id);
    await admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
    product.push((await who("post", "/seller/products").send({ title: `Rf item ${i} ${stamp}`, categoryId, price: i ? "20.00" : "10.00", stock: 50 }).expect(201)).body.id);
  }
});

afterAll(async () => {
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: shop } } });
  await prisma.seller.deleteMany({ where: { id: { in: shop } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

let n = 0;
const ref = () => `RF-${stamp}-${n++}`;
/** $10 from shop a, $20 from shop b, $5.99 delivery. */
async function order() {
  for (const productId of product) await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  return (await buyer("post", "/orders").send({ address }).expect(201)).body.id as string;
}
const pay = (orderId: string, reference?: string) => admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference });
const cancel = async (orderId: string, i: number) => {
  const s = await prisma.shipment.findFirstOrThrow({ where: { orderId, sellerId: shop[i]! } });
  await admin("patch", `/admin/shipments/${s.id}`).send({ status: "CANCELLED" }).expect(200);
};
const view = async (orderId: string) =>
  (await admin("get", `/admin/orders?q=${orderId}`).expect(200)).body.items.find((o: { id: string }) => o.id === orderId);
const refund = (orderId: string, amount: string, reference = ref()) => admin("post", `/admin/orders/${orderId}/refunds`).send({ amount, reference });

describe("payment references and refunds", () => {
  it("needs a reference to record a payment", async () => {
    const id = await order();
    await pay(id).expect(400);
    await pay(id, "  ").expect(400);
    await pay(id, ref()).expect(200);
  });

  it("owes nothing back for what was cancelled before the customer paid", async () => {
    const id = await order();
    await cancel(id, 0);
    await pay(id, ref()).expect(200); // $31.99 collected (shop b's $20 plus delivery and tax), not $41.99
    expect((await view(id)).refundDue).toBe("0.00");
    expect((await refund(id, "10.00").expect(409)).body.error.code).toBe("NOTHING_DUE");
  });

  it("records part refunds once each, then marks the order refunded", async () => {
    const id = await order();
    await pay(id, ref()).expect(200);
    await cancel(id, 0);
    expect((await view(id)).refundDue).toBe("10.00");
    expect((await refund(id, "9.00").expect(409)).body.error.code).toBe("AMOUNT_CHANGED");
    const both = await Promise.all([refund(id, "10.00"), refund(id, "10.00")]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await view(id)).toMatchObject({ refundDue: "0.00", refunded: "10.00", payment: { status: "PAID" } });

    await cancel(id, 1); // nothing left: the rest, the delivery fee and the tax
    expect((await view(id)).refundDue).toBe("31.99");
    const used = ref();
    await refund(id, "31.99", used).expect(201);
    expect(await view(id)).toMatchObject({ refundDue: "0.00", refunded: "41.99", payment: { status: "REFUNDED" } });

    const other = await order();
    await pay(other, ref()).expect(200);
    await cancel(other, 0);
    expect((await refund(other, "10.00", used).expect(409)).body.error.code).toBe("REFERENCE_USED");
  });

  it("refunding a whole order records what was left to give back", async () => {
    const id = await order();
    await pay(id, ref()).expect(200);
    await admin("patch", `/admin/orders/${id}/payment`).send({ status: "REFUNDED" }).expect(400);
    await admin("patch", `/admin/orders/${id}/payment`).send({ status: "REFUNDED", reference: ref() }).expect(200);
    const rows = await prisma.refund.findMany({ where: { orderId: id } });
    expect(rows.map((r) => r.amountMinor)).toEqual([4199n]);
    expect(rows[0]!.recordedBy).toBeTruthy();
  });

  it("is for admins only", async () => {
    await shopA("post", `/admin/orders/x/refunds`).send({ amount: "1.00", reference: "x" }).expect(403);
  });
});
