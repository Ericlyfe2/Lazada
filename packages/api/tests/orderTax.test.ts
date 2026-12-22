import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

/** The flat $6.00 tax on every order, and pay on delivery being off unless the shop switches it on. */
const app = createApp();
const stamp = Date.now();
const emails = { admin: `tax-admin-${stamp}@lazaada.test`, seller: `tax-seller-${stamp}@lazaada.test`, buyer: `tax-buyer-${stamp}@lazaada.test` };
type Verb = "get" | "post" | "patch";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let shop = "";
let product = "";
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };

beforeAll(async () => {
  [admin, seller, buyer] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  shop = (await seller("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name: `Tax ${stamp}`, city: "Austin, TX" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${shop}`).send({ status: "APPROVED" }).expect(200);
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  product = (await seller("post", "/seller/products").send({ title: `Tax item ${stamp}`, categoryId, price: "20.00", stock: 50 }).expect(201)).body.id;
});

afterAll(async () => {
  const ids = (await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } })).map((u) => u.id);
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: shop } } } });
  await prisma.product.deleteMany({ where: { sellerId: shop } });
  await prisma.seller.deleteMany({ where: { id: shop } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const add = (qty = 1) => buyer("post", "/cart/items").send({ productId: product, qty }).expect(201);
const order = (method = "cod", currency = "USD") => buyer("post", "/orders").set("X-Currency", currency).send({ address, shippingMethod: "standard", paymentMethod: method });

describe("the $6.00 tax", () => {
  it("is in the cart's totals, once per order however many items there are", async () => {
    await add(3);
    const cart = (await buyer("get", "/cart").expect(200)).body;
    for (const o of cart.shippingOptions) {
      expect(o.tax.baseMinor).toBe(600);
      expect(o.charged.baseMinor).toBe(6000 + o.shipping.baseMinor + 600);
    }
    const placed = (await order().expect(201)).body;
    expect(placed.tax.baseMinor).toBe(600);
    expect(placed.total.baseMinor).toBe(6000 + 599 + 600);
  });

  it("shows on the receipt and the invoice, and the parts always add up", async () => {
    await add();
    const id = (await order().expect(201)).body.id as string;
    const receipt = (await buyer("get", `/orders/${id}/receipt`).expect(200)).body;
    expect(receipt.tax.baseMinor).toBe(600);
    const inv = (await admin("get", `/admin/invoices/${id}`).expect(200)).body;
    expect(inv).toMatchObject({ subtotal: "20.00", shipping: "5.99", tax: "6.00", total: "31.99" });
    await add();
    const cedis = (await order("cod", "GHS").expect(201)).body;
    expect(cedis.subtotal.displayMinor + cedis.shipping.displayMinor + cedis.tax.displayMinor).toBe(cedis.total.displayMinor);
  });

  it("is kept by the shop's owner, not paid to the seller, and counted in Finance", async () => {
    const before = (await admin("get", "/admin/finance").expect(200)).body.totals.tax;
    await add();
    const id = (await order().expect(201)).body.id as string;
    const shipment = await prisma.shipment.findFirstOrThrow({ where: { orderId: id } });
    await admin("patch", `/admin/orders/${id}/payment`).send({ status: "PAID", reference: `TAX-${stamp}` }).expect(200);
    for (const status of ["SHIPPED", "DELIVERED"]) await seller("patch", `/seller/orders/${shipment.id}`).send({ status }).expect(200);
    const totals = (await admin("get", "/admin/finance").expect(200)).body;
    expect(Number(totals.totals.tax) - Number(before)).toBeCloseTo(6);
    expect(totals.sales.find((s: { orderId: string }) => s.orderId === id)).toMatchObject({ items: "20.00", sellerShare: "18.00" });
  });

  it("does not change an order placed before the tax existed", async () => {
    await add();
    const id = (await order().expect(201)).body.id as string;
    await prisma.order.update({ where: { id }, data: { taxMinor: 0n, totalMinor: 2599n, displayTotalMinor: 2599n } });
    const old = (await buyer("get", `/orders/${id}`).expect(200)).body;
    expect(old.tax.baseMinor).toBe(0);
    expect(old.total.baseMinor).toBe(2599);
  });
});

describe("pay on delivery", () => {
  it("is not offered and not accepted unless the shop switches it on", async () => {
    const was = process.env["PAY_ON_DELIVERY"];
    delete process.env["PAY_ON_DELIVERY"];
    try {
      const ids = ((await buyer("get", "/payments/methods").expect(200)).body.methods as { id: string }[]).map((m) => m.id);
      expect(ids).not.toContain("cod");
      expect(ids).not.toContain("momo");
      await add();
      for (const m of ["cod", "momo"]) expect((await order(m).expect(400)).body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
      expect((await buyer("get", "/cart").expect(200)).body.itemCount).toBeGreaterThan(0); // the cart is untouched
    } finally {
      if (was !== undefined) process.env["PAY_ON_DELIVERY"] = was;
    }
    expect(((await buyer("get", "/payments/methods").expect(200)).body.methods as { id: string }[]).map((m) => m.id)).toContain("cod");
  });
});
