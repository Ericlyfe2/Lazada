import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

// Every expected figure here is worked out by hand, in pesewas, and compared with the rows stored.
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "buyer"].map((n) => `mc-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch" | "put";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
type Caller = ReturnType<typeof as>;
let admin: Caller, shopA: Caller, shopB: Caller, buyer: Caller;
const shop = { a: "", b: "" };
const product = { a: "", b: "" };

beforeAll(async () => {
  [admin, shopA, shopB, buyer] = (await Promise.all(emails.map(signUp))).map(as) as [Caller, Caller, Caller, Caller];
  for (const who of [admin, shopA, shopB, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [key, who, price] of [["a", shopA, "19.99"], ["b", shopB, "0.45"]] as const) {
    shop[key] = (await who("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Sum ${key} ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
    await admin("patch", `/admin/sellers/${shop[key]}`).send({ status: "APPROVED" }).expect(200);
    product[key] = (await who("post", "/seller/products").send({ title: `Sum item ${key} ${stamp}`, categoryId, price, stock: 20 }).expect(201)).body.id;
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

describe("a two-shop order, checked by hand", () => {
  it("stores the expected amounts, keeps old rates, and settles them once", async () => {
    await admin("put", `/admin/commission/sellers/${shop.a}`).send({ percent: 12.5 }).expect(200);
    await admin("put", `/admin/commission/sellers/${shop.b}`).send({ percent: 10 }).expect(200);
    await buyer("post", "/cart/items").send({ productId: product.a, qty: 3 }).expect(201);
    await buyer("post", "/cart/items").send({ productId: product.b, qty: 1 }).expect(201);
    // prices sent by the browser are ignored
    const orderId: string = (await buyer("post", "/orders").send({ address, totalMinor: 1, items: [] }).expect(201)).body.id;

    const stored = () => prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { payment: true, shipments: true } });
    const o = await stored();
    // a: 3 × 1999 = 5997; b: 45; delivery is read back and checked in the total
    expect(o.subtotalMinor).toBe(6042n);
    expect(o.totalMinor).toBe(6042n + o.shippingMinor + 600n);
    expect(o.payment!.amountMinor).toBe(o.totalMinor);
    const of = (id: string) => o.shipments.find((s) => s.sellerId === id)!;
    // 12.5% of 5997 = 749.625 → 750; 10% of 45 = 4.5 → 5
    expect([of(shop.a).commissionMinor, of(shop.b).commissionMinor]).toEqual([750n, 5n]);

    await admin("put", `/admin/commission/sellers/${shop.a}`).send({ percent: 40 }).expect(200);
    expect((await stored()).shipments.find((s) => s.sellerId === shop.a)).toMatchObject({ commissionBps: 1250, commissionMinor: 750n });

    for (const [id, who] of [[of(shop.a).id, shopA], [of(shop.b).id, shopB]] as const) {
      for (const status of ["SHIPPED", "DELIVERED"]) await who("patch", `/seller/orders/${id}`).send({ status }).expect(200);
    }
    expect((await shopA("get", "/seller/earnings").expect(200)).body).toMatchObject({ due: "0.00", waiting: "52.47" });
    const pay = () => admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `MC-${orderId}` });
    expect((await Promise.all([pay(), pay()])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.paymentEvent.count({ where: { orderId } })).toBe(1);
    expect((await shopA("get", "/seller/earnings").expect(200)).body).toMatchObject({ due: "52.47", owed: "52.47" });

    const payout = () => admin("post", "/admin/payouts").send({ sellerId: shop.a, amount: "52.47", reference: `MC-OUT-${orderId}` });
    expect((await Promise.all([payout(), payout()])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await prisma.payout.findMany({ where: { sellerId: shop.a } })).map((p) => p.amountMinor)).toEqual([5247n]);
  });
});
