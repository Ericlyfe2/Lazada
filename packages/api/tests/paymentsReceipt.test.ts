import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReceiptPayload } from "@lazaada/shared";

// Only the outgoing email is replaced, so the test can count how many times a customer would be emailed.
const sent = vi.fn();
vi.mock("../src/lib/email.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/email.js")>()),
  sendPaymentConfirmationEmail: (...args: unknown[]) => {
    sent(...args);
    return Promise.resolve();
  },
}));

import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { applyProviderResult } from "../src/modules/payments/service.js";
import { signUp } from "./signUp.js";

/**
 * The receipt page's data and the "payment received" email: the receipt tells the truth about who confirmed the
 * money, is private to the customer, masks the wallet; the email goes out once however many times the provider
 * result is applied.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `rc-admin-${stamp}@lazaada.test`,
  seller: `rc-seller-${stamp}@lazaada.test`,
  buyer: `rc-buyer-${stamp}@lazaada.test`,
  other: `rc-other-${stamp}@lazaada.test`,
};
type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let other: ReturnType<typeof as>;
let shop = "";
let product = "";
let buyerId = "";
let seq = 0;

beforeAll(async () => {
  [admin, seller, buyer, other] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  buyerId = (await prisma.user.findUniqueOrThrow({ where: { email: emails.buyer } })).id;
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  shop = (await seller("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name: `Receipt shop ${stamp}`, city: "Austin, TX" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${shop}`).send({ status: "APPROVED" }).expect(200);
  product = (await seller("post", "/seller/products").send({ title: `Receipt item ${stamp}`, categoryId, price: "20.00", stock: 200 }).expect(201)).body.id;
});

beforeEach(() => sent.mockClear());

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  const orders = (await prisma.order.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((o) => o.id);
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: shop } } } });
  await prisma.product.deleteMany({ where: { sellerId: shop } });
  await prisma.seller.deleteMany({ where: { id: shop } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

async function place(method: "mtn" | "cod"): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await buyer("post", "/cart/items").send({ productId: product, qty: 2 }).expect(201);
  return (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: method }).expect(201)).body.id as string;
}
async function attempt(orderId: string, over: Record<string, unknown> = {}) {
  seq += 1;
  const amountMinor = (await prisma.payment.findUniqueOrThrow({ where: { orderId } })).amountMinor;
  return prisma.paymentAttempt.create({
    data: {
      orderId, userId: buyerId, provider: "MTN_MOMO", status: "PENDING", amountMinor, phone: "233240000123",
      internalReference: `rc-${stamp}-ref-${seq}`, idempotencyKey: `rc-${stamp}-idem-${seq}`, providerReference: `rc-${stamp}-prov-${seq}`,
      expiresAt: new Date(Date.now() + 600_000), ...over,
    },
  });
}
/** A provider confirmation. Each real payment has its own provider reference, and the database refuses a reused one. */
const success = (ref: string) => ({ status: "SUCCEEDED" as const, providerReference: ref, failure: null, instructions: null });

describe("receipt", () => {
  it("an unpaid cash-on-delivery order says nothing has been confirmed", async () => {
    const id = await place("cod");
    const r: ReceiptPayload = (await buyer("get", `/orders/${id}/receipt`).expect(200)).body;
    expect(r.number).toBe(id.slice(0, 8).toUpperCase());
    expect(r.payment).toMatchObject({ method: "COD", status: "PENDING", confirmation: "none", paidAt: null, reference: null, wallet: null });
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({ qty: 2, shop: `Receipt shop ${stamp}` });
    expect(r.lines[0]?.unitPrice.formatted).toMatch(/20\.00/);
    expect(r.lines[0]?.lineTotal.formatted).toMatch(/40\.00/);
    expect(r.subtotal.formatted).toMatch(/40\.00/);
    expect(r.shipping.formatted).toMatch(/5\.99/);
    expect(r.total.formatted).toMatch(/51\.99/);
    expect(r.deliverTo).toMatchObject({ name: "Ama Mensah", city: "Austin", region: "TX", postalCode: "78701" });
  });

  it("a payment the provider confirmed shows the provider reference and a masked wallet", async () => {
    const id = await place("mtn");
    const a = await attempt(id);
    await applyProviderResult(a.id, success(`MTN-TXN-${stamp}-a`), "PROVIDER");
    const res = await buyer("get", `/orders/${id}/receipt`).expect(200);
    const r: ReceiptPayload = res.body;
    expect(r.payment).toMatchObject({ method: "MTN_MOMO", status: "PAID", confirmation: "provider", reference: `MTN-TXN-${stamp}-a` });
    expect(r.payment.paidAt).not.toBeNull();
    expect(r.payment.wallet).toBe("024 ••• 23");
    expect(JSON.stringify(res.body)).not.toContain("233240000123");
    expect(JSON.stringify(res.body)).not.toContain("0240000123");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("a payment recorded by hand is labelled as such and shows no provider reference", async () => {
    const id = await place("cod");
    await prisma.payment.update({ where: { orderId: id }, data: { status: "PAID", paidAt: new Date(), reference: "HAND-1", providerReference: "should-not-show" } });
    const r: ReceiptPayload = (await buyer("get", `/orders/${id}/receipt`).expect(200)).body;
    expect(r.payment.confirmation).toBe("manual");
    expect(r.payment.reference).toBeNull();
  });

  it("is private to the customer who placed the order", async () => {
    const id = await place("cod");
    await other("get", `/orders/${id}/receipt`).expect(404);
    await admin("get", `/orders/${id}/receipt`).expect(404); // staff use the admin order view, not the customer receipt
    await request(app).get(`/api/v1/orders/${id}/receipt`).expect(401);
    await buyer("get", `/orders/00000000-0000-0000-0000-000000000000/receipt`).expect(404);
  });
});

describe("payment received email", () => {
  it("goes out once when the provider confirms, however often the same result is applied", async () => {
    const id = await place("mtn");
    const a = await attempt(id);
    const ref = success(`MTN-TXN-${stamp}-b`);
    await applyProviderResult(a.id, ref, "PROVIDER");
    await applyProviderResult(a.id, ref, "PROVIDER"); // duplicate callback
    await applyProviderResult(a.id, ref, "CUSTOMER"); // a poll that sees the same answer
    expect(sent).toHaveBeenCalledTimes(1);
    const arg = sent.mock.calls[0]?.[0] as { to: string; orderNumber: string; amount: string; orderId: string };
    expect(arg).toMatchObject({ to: emails.buyer, orderNumber: id.slice(0, 8).toUpperCase(), amount: "$51.99", orderId: id });
    // and the money was only booked once
    expect(await prisma.financialLedgerEntry.count({ where: { orderId: id, type: "COLLECTION" } })).toBe(1);
    expect(await prisma.paymentEvent.count({ where: { orderId: id, status: "PAID" } })).toBe(1);
  });

  it("goes out once even when many callbacks arrive at the same moment", async () => {
    const id = await place("mtn");
    const a = await attempt(id);
    const ref = success(`MTN-TXN-${stamp}-c`);
    await Promise.all(Array.from({ length: 6 }, () => applyProviderResult(a.id, ref, "PROVIDER")));
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await prisma.financialLedgerEntry.count({ where: { orderId: id, type: "COLLECTION" } })).toBe(1);
  });

  it("is not sent for a failed or still-pending payment, or for an order that is not online", async () => {
    const failed = await place("mtn");
    const f = await attempt(failed);
    await applyProviderResult(f.id, { status: "FAILED", providerReference: null, failure: { code: "DECLINED", message: "Declined" }, instructions: null }, "PROVIDER");
    const waiting = await place("mtn");
    const w = await attempt(waiting);
    await applyProviderResult(w.id, { status: "PENDING", providerReference: null, failure: null, instructions: "Approve it" }, "PROVIDER");
    await place("cod");
    expect(sent).not.toHaveBeenCalled();
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: failed } })).status).toBe("PENDING");
  });

  it("a failing mail server cannot undo the payment", async () => {
    sent.mockImplementationOnce(() => {
      throw new Error("mail down");
    });
    const id = await place("mtn");
    const a = await attempt(id);
    await applyProviderResult(a.id, success(`MTN-TXN-${stamp}-d`), "PROVIDER");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: id } })).status).toBe("PAID");
  });
});
