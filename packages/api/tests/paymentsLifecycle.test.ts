import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

/**
 * Order lifecycle around online payments: an order paid through a wallet is only fulfilled after the
 * provider-verified payment, sellers see payment state (never wallet data), and unpaid online orders
 * can be released by an explicit, configurable policy. No provider is called in this file.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `life-admin-${stamp}@lazaada.test`,
  sellerA: `life-sellera-${stamp}@lazaada.test`,
  sellerB: `life-sellerb-${stamp}@lazaada.test`,
  buyer: `life-buyer-${stamp}@lazaada.test`,
};

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let sellerA: ReturnType<typeof as>;
let sellerB: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let shopA = "";
let shopB = "";
let productA = "";
let productB = "";

beforeAll(async () => {
  [admin, sellerA, sellerB, buyer] = (await Promise.all([emails.admin, emails.sellerA, emails.sellerB, emails.buyer].map(signUp))).map(as) as [
    typeof admin, typeof admin, typeof admin, typeof admin,
  ];
  for (const who of [admin, sellerA, sellerB, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  const apply = (who: typeof admin, name: string) =>
    who("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name, city: "Accra" }).expect(201);
  shopA = (await apply(sellerA, `Life A ${stamp}`)).body.shop.id;
  shopB = (await apply(sellerB, `Life B ${stamp}`)).body.shop.id;
  for (const id of [shopA, shopB]) await admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
  productA = (await sellerA("post", "/seller/products").send({ title: `Life item A ${stamp}`, categoryId, price: "40.00", stock: 50 }).expect(201)).body.id;
  productB = (await sellerB("post", "/seller/products").send({ title: `Life item B ${stamp}`, categoryId, price: "25.00", stock: 50 }).expect(201)).body.id;
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } });
  const orders = await prisma.order.findMany({ where: { userId: { in: users.map((u) => u.id) } }, select: { id: true } });
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders.map((o) => o.id) } } });
  await prisma.order.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: { in: [shopA, shopB] } } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: [shopA, shopB] } } });
  await prisma.seller.deleteMany({ where: { id: { in: [shopA, shopB] } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: users.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

async function place(paymentMethod: "mtn" | "telecel" | "flash" | "cod" | "momo", both = false): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await buyer("post", "/cart/items").send({ productId: productA, qty: 1 }).expect(201);
  if (both) await buyer("post", "/cart/items").send({ productId: productB, qty: 1 }).expect(201);
  const res = await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod }).expect(201);
  return res.body.id as string;
}

const shipmentOf = async (orderId: string, sellerId: string) => prisma.shipment.findFirstOrThrow({ where: { orderId, sellerId } });

describe("fulfilment follows verified payment", () => {
  it("refuses to ship an online-wallet order until the provider has verified the payment", async () => {
    const orderId = await place("mtn");
    const s = await shipmentOf(orderId, shopA);
    const refused = await sellerA("patch", `/seller/orders/${s.id}`).send({ status: "SHIPPED" }).expect(409);
    expect(refused.body.error.code).toBe("PAYMENT_NOT_VERIFIED");
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("PROCESSING");
    // an admin cannot bypass it either
    await admin("patch", `/admin/shipments/${s.id}`).send({ status: "SHIPPED" }).expect(409);

    // once the provider-verified payment exists the same shipment can go
    await prisma.payment.update({ where: { orderId }, data: { status: "PAID", verified: true, verifiedAt: new Date(), provider: "MTN_MOMO" } });
    await sellerA("patch", `/seller/orders/${s.id}`).send({ status: "SHIPPED" }).expect(200);
  });

  it.each(["telecel", "flash"] as const)("applies the same gate to %s", async (method) => {
    const orderId = await place(method);
    const s = await shipmentOf(orderId, shopA);
    const refused = await sellerA("patch", `/seller/orders/${s.id}`).send({ status: "SHIPPED" }).expect(409);
    expect(refused.body.error.code).toBe("PAYMENT_NOT_VERIFIED");
  });

  it("does not change pay-on-delivery orders: they ship before any money moves", async () => {
    for (const method of ["cod", "momo"] as const) {
      const orderId = await place(method);
      const s = await shipmentOf(orderId, shopA);
      await sellerA("patch", `/seller/orders/${s.id}`).send({ status: "SHIPPED" }).expect(200);
    }
  });

  it("still lets an unpaid online order be cancelled and puts its stock back", async () => {
    const before = (await prisma.productVariant.findFirstOrThrow({ where: { productId: productA } })).stock;
    const orderId = await place("mtn");
    expect((await prisma.productVariant.findFirstOrThrow({ where: { productId: productA } })).stock).toBe(before - 1);
    await buyer("post", `/orders/${orderId}/cancel`).expect(200);
    expect((await prisma.productVariant.findFirstOrThrow({ where: { productId: productA } })).stock).toBe(before);
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("VOID");
  });
});

describe("what a seller may see of a payment", () => {
  it("shows only its own shipment with the method and status, never wallet numbers or other shops", async () => {
    const orderId = await place("mtn", true);
    await prisma.paymentAttempt.create({
      data: { orderId, userId: (await prisma.user.findUniqueOrThrow({ where: { email: emails.buyer } })).id, provider: "MTN_MOMO", amountMinor: 8000n, phone: "233240000000", internalReference: `PAY-life-${stamp}`, idempotencyKey: `life-${stamp}-0123456789`, expiresAt: new Date(Date.now() + 60_000) },
    });
    const mine = await sellerA("get", "/seller/orders").expect(200);
    const row = mine.body.items.find((i: { orderId: string }) => i.orderId === orderId);
    expect(row.payment).toEqual({ method: "MTN_MOMO", status: "PENDING", verified: false });
    expect(row.items.map((i: { title: string }) => i.title)).toEqual([`Life item A ${stamp}`]);
    const text = JSON.stringify(mine.body);
    expect(text).not.toContain("233240000000");
    expect(text).not.toContain("PAY-life");
    expect(text).not.toContain(`Life item B ${stamp}`);
    const theirs = await sellerB("get", "/seller/orders").expect(200);
    expect(theirs.body.items.find((i: { orderId: string }) => i.orderId === orderId).items.map((i: { title: string }) => i.title)).toEqual([`Life item B ${stamp}`]);
  });

  it("will not let a seller change a payment or a shipment that is not theirs", async () => {
    const orderId = await place("cod");
    const bShipment = await shipmentOf(orderId, shopA);
    await sellerB("patch", `/seller/orders/${bShipment.id}`).send({ status: "SHIPPED" }).expect(404);
    await sellerA("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: "X" }).expect(403);
  });
});

describe("seller earnings follow confirmed money", () => {
  const dueOf = async () => (await sellerA("get", "/seller/earnings").expect(200)).body as { due: string; waiting: string };

  it("an online order marked paid by hand is not owed to the shop until the provider confirms it", async () => {
    const before = await dueOf();
    const orderId = await place("mtn");
    const s = await shipmentOf(orderId, shopA);
    await prisma.shipment.update({ where: { id: s.id }, data: { status: "DELIVERED" } });
    // paid by hand, not provider-verified
    await prisma.payment.update({ where: { orderId }, data: { status: "PAID", paidAt: new Date(), verified: false } });
    const hand = await dueOf();
    expect(hand.due).toBe(before.due);
    expect(Number(hand.waiting)).toBeGreaterThan(Number(before.waiting));

    await prisma.payment.update({ where: { orderId }, data: { verified: true, verifiedAt: new Date(), provider: "MTN_MOMO" } });
    const confirmed = await dueOf();
    // 40.00 item less the 10% platform commission
    expect(Number(confirmed.due) - Number(before.due)).toBeCloseTo(36, 2);
  });

  it("cash on delivery still counts once it is marked paid, and a shop never sees another shop's earnings", async () => {
    const before = await dueOf();
    const orderId = await place("cod");
    const s = await shipmentOf(orderId, shopA);
    await prisma.shipment.update({ where: { id: s.id }, data: { status: "DELIVERED" } });
    await prisma.payment.update({ where: { orderId }, data: { status: "PAID", paidAt: new Date() } });
    expect(Number((await dueOf()).due) - Number(before.due)).toBeCloseTo(36, 2);
    // shop B has no delivered, paid order from this test
    const b = (await sellerB("get", "/seller/earnings").expect(200)).body as { due: string };
    expect(Number(b.due)).toBe(0);
  });
});
