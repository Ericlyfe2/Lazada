import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "seller", "buyer"].map((n) => `fin-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch" | "put";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let sellerId = "";
let categoryId = "";

beforeAll(async () => {
  [admin, seller, buyer] = (await Promise.all(emails.map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Fin ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
});

afterAll(async () => {
  await prisma.commissionRate.deleteMany({});
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

let n = 0;
const newProduct = async (stock = 20) =>
  (await seller("post", "/seller/products").send({ title: `Fin item ${stamp} ${n++}`, categoryId, price: "10.00", stock }).expect(201)).body.id as string;
const addToCart = (productId: string, qty = 1) => buyer("post", "/cart/items").send({ productId, qty }).expect(201);
const place = () => buyer("post", "/orders").send({ address });
const emptyCart = () => prisma.cartItem.deleteMany({ where: { cart: { user: { email: emails[2]! } } } });
const shipmentOf = (orderId: string) => prisma.shipment.findFirstOrThrow({ where: { orderId, sellerId } });
const deliver = async (shipmentId: string) => {
  for (const status of ["SHIPPED", "DELIVERED"]) await seller("patch", `/seller/orders/${shipmentId}`).send({ status }).expect(200);
};
const setPayment = (orderId: string, status: string, reference?: string) => admin("patch", `/admin/orders/${orderId}/payment`).send({ status, reference: reference ?? `FIN-${stamp}-${n++}` });
const order = async (qty = 1) => {
  await addToCart(await newProduct(), qty);
  return (await place().expect(201)).body.id as string;
};

describe("stock and price safety", () => {
  it("does not let a merged guest cart hold more than is in stock", async () => {
    const productId = await newProduct(3);
    const guest = request.agent(app);
    await guest.post("/api/v1/cart/items").send({ productId, qty: 3 }).expect(201);
    const token = await signUp(`fin-guest-${stamp}@lazaada.test`);
    await request(app).post("/api/v1/cart/items").set("Authorization", `Bearer ${token}`).send({ productId, qty: 2 }).expect(201);
    await guest.post("/api/v1/auth/session").set("Authorization", `Bearer ${token}`).expect(200);
    const mine = await guest.get("/api/v1/cart").set("Authorization", `Bearer ${token}`).expect(200);
    expect(mine.body.itemCount).toBe(3);
    await prisma.productVariant.updateMany({ where: { productId }, data: { stock: 1 } });
    const second = request.agent(app);
    await second.post("/api/v1/cart/items").send({ productId, qty: 1 }).expect(201);
    await second.post("/api/v1/auth/session").set("Authorization", `Bearer ${token}`).expect(200);
    expect((await second.get("/api/v1/cart").set("Authorization", `Bearer ${token}`)).body.itemCount).toBe(1);
    await prisma.cartItem.deleteMany({ where: { variant: { productId } } });
    await prisma.user.deleteMany({ where: { email: `fin-guest-${stamp}@lazaada.test` } });
  });

  it("never charges an out-of-date price", async () => {
    await emptyCart();
    const productId = await newProduct();
    await addToCart(productId);
    await seller("patch", `/seller/products/${productId}`).send({ price: "12.00" }).expect(200);
    expect((await place().expect(409)).body.error.code).toBe("PRICE_CHANGED");
    expect((await buyer("get", "/cart").expect(200)).body.subtotal.baseMinor).toBe(1200);
    await place().expect(201);
  });

  it("changes nothing when part of a product edit fails", async () => {
    const productId = await newProduct(5);
    await seller("patch", `/seller/products/${productId}`).send({ stock: 9, categoryId: "00000000-0000-0000-0000-000000000000" }).expect(404);
    expect((await prisma.productVariant.findFirstOrThrow({ where: { productId } })).stock).toBe(5);
  });
});

describe("commission", () => {
  it("lets an admin set the platform rate and a shop's own rate, and freezes it on the order", async () => {
    await seller("put", "/admin/commission").send({ percent: 1 }).expect(403);
    await admin("put", "/admin/commission").send({ percent: 80 }).expect(400);
    await admin("put", "/admin/commission").send({ percent: 12.5 }).expect(200);
    await emptyCart();
    const platform = await order(2);
    expect(await shipmentOf(platform)).toMatchObject({ commissionBps: 1250, commissionMinor: 250n });

    await admin("put", `/admin/commission/sellers/${sellerId}`).send({ percent: 5 }).expect(200);
    const own = await order(2);
    expect(await shipmentOf(own)).toMatchObject({ commissionBps: 500, commissionMinor: 100n });
    expect((await shipmentOf(platform)).commissionBps).toBe(1250);
    expect((await seller("get", "/seller/earnings")).body.commissionPercent).toBe(5);

    await admin("put", `/admin/commission/sellers/${sellerId}`).send({ percent: null }).expect(200);
    expect((await seller("get", "/seller/earnings")).body.commissionPercent).toBe(12.5);
    await admin("put", "/admin/commission").send({ percent: 10 }).expect(200);
  });
});

describe("payment records", () => {
  it("keeps a history of hand-recorded payments, never calling them verified", async () => {
    await emptyCart();
    const orderId = await order();
    const paid = await setPayment(orderId, "PAID", `REF-${stamp}`).expect(200);
    expect(paid.body.payment).toMatchObject({ status: "PAID", verified: false });
    await setPayment(orderId, "REFUNDED").expect(200);
    const events = await prisma.paymentEvent.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => [e.status, e.source])).toEqual([["PAID", "MANUAL"], ["REFUNDED", "MANUAL"]]);
    expect(events[0]!.recordedBy).not.toBeNull();
  });

  it("will not use one transfer reference to pay two orders", async () => {
    const a = await order();
    const b = await order();
    await setPayment(a, "PAID", `DUP-${stamp}`).expect(200);
    expect((await setPayment(b, "PAID", `DUP-${stamp}`).expect(409)).body.error.code).toBe("REFERENCE_USED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: b } })).status).toBe("PENDING");
  });
});

describe("finance dashboard", () => {
  it("splits each successful sale into Lazaada's commission and the seller's share", async () => {
    await emptyCart();
    const orderId = await order(3);
    await deliver((await shipmentOf(orderId)).id);
    await setPayment(orderId, "PAID").expect(200);
    const res = await admin("get", "/admin/finance").expect(200);
    expect(res.body.commissionPercent).toBe(10);
    expect(res.body.sales.find((s: { orderId: string }) => s.orderId === orderId)).toMatchObject({
      items: "30.00", commissionPercent: 10, commission: "3.00", sellerShare: "27.00", verified: false,
    });
    expect(res.body.shops.find((s: { sellerId: string }) => s.sellerId === sellerId)).toMatchObject({ outstanding: "27.00", paidOut: "0.00", ownPercent: null });
    expect(res.body.totals).toMatchObject({ collectedVerified: "0.00", commissionEarned: expect.any(String), outstanding: expect.any(String), toRefund: expect.any(String) });
    await seller("get", "/admin/finance").expect(403);
  });
});
