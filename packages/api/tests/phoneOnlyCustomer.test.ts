import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp, usLocal, usPhone } from "./signUp.js";

/**
 * A customer who signed up with a mobile number has no email address. The account holds a stand-in for one, which nobody
 * may ever see: staff get the number instead, wherever an order names its customer.
 */
const app = createApp();
const stamp = Date.now();
const emails = { admin: `phoneonly-admin-${stamp}@lazaada.test`, seller: `phoneonly-seller-${stamp}@lazaada.test` };
const phone = usPhone(String(stamp).slice(-7), 7);
const STAND_IN = "lazaada.invalid";
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let sellerId = "";
let orderId = "";
let buyerId = "";

beforeAll(async () => {
  admin = as(await signUp(emails.admin));
  const seller = as(await signUp(emails.seller));
  await admin("get", "/me").expect(200);
  await seller("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name: `Phone shop ${stamp}`, city: "Austin, TX" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  const productId = (await seller("post", "/seller/products").send({ title: `Phone item ${stamp}`, categoryId, price: "40.00", stock: 5 }).expect(201)).body.id;

  const signedUp = await request(app).post("/api/v1/auth/signup/phone").send({ firstName: "Ama", lastName: "Mensah", phone: usLocal(phone), password: "Passw0rd!23" }).expect(201);
  const cookie = (signedUp.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
  const buyer = (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Cookie", cookie);
  buyerId = (await buyer("get", "/me").expect(200)).body.id;
  await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  orderId = (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod" }).expect(201)).body.id;
  await prisma.paymentAttempt.create({ data: { orderId, userId: buyerId, provider: "MTN_MOMO", status: "FAILED", amountMinor: 5199n, currency: "USD", idempotencyKey: `phone-only-${stamp}`, internalReference: `PHONE-ONLY-${stamp}`, expiresAt: new Date() } });
});

afterAll(async () => {
  await prisma.order.deleteMany({ where: { userId: buyerId } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  const ids = (await prisma.user.findMany({ where: { OR: [{ id: buyerId }, { email: { in: Object.values(emails) } }] }, select: { id: true } })).map((u) => u.id);
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const open = async (path: string) => {
  const res = await admin("get", path).expect(200);
  expect(res.text, path).not.toContain(STAND_IN);
  return res;
};

describe("a customer with a mobile number and no email", () => {
  it("is billed by name and number on the invoice", async () => {
    const invoice = (await open(`/admin/invoices/${orderId}`)).body;
    expect(invoice.billTo).toEqual({ name: "Ama Mensah", contact: usLocal(phone), address: "1 Ring Rd, Austin, TX 78701" });
    expect(invoice.customer).toBe(usLocal(phone));
  });

  it.each(["/admin/invoices", "/admin/payments", "/admin/payments/attempts"])("is shown by number in %s", async (path) => {
    expect((await open(`${path}?q=${orderId}`)).body.items).toMatchObject([{ orderId, customer: usLocal(phone) }]);
  });

  it("is shown by number on the order, and on the payment attempt", async () => {
    expect((await open(`/admin/orders?q=${orderId}`)).body.items).toMatchObject([{ id: orderId, email: usLocal(phone) }]);
    const { id } = await prisma.paymentAttempt.findFirstOrThrow({ where: { orderId } });
    const { body } = await open(`/admin/payments/attempts/${id}`);
    expect([body.attempt.customer, body.order.customer]).toEqual([usLocal(phone), usLocal(phone)]);
  });

  it.each(["/admin/invoices", "/admin/payments", "/admin/payments/attempts", "/admin/orders"])("is found in %s by the number as it is shown there", async (path) => {
    const { items } = (await admin("get", `${path}?q=${encodeURIComponent(usLocal(phone))}`).expect(200)).body as { items: { id?: string; orderId?: string }[] };
    expect(items.map((i) => i.orderId ?? i.id)).toEqual([orderId]);
  });

  it.each(["/admin/invoices/export.csv", "/admin/payments/export.csv"])("keeps the number hidden in %s", async (path) => {
    const { text } = await open(`${path}?q=${orderId}`);
    expect(text).toContain(orderId);
    expect(text).toContain(`(•••) •••-••${phone.slice(-2)}`);
    expect(text).not.toContain(usLocal(phone));
    expect(text).not.toContain(phone.slice(2));
  });

  it("is shown by number to the delivery desk when the order has no address", async () => {
    await prisma.order.update({ where: { id: orderId }, data: { addressId: null } });
    const row = (await open("/admin/deliveries?view=waiting&take=100")).body.items.find((d: { orderNumber: string }) => d.orderNumber === orderId.slice(0, 8).toUpperCase());
    expect(row.customer).toBe(usLocal(phone));
    expect((await open(`/admin/invoices/${orderId}`)).body.billTo).toEqual({ name: "Ama Mensah", contact: usLocal(phone), address: null });
  });
});
