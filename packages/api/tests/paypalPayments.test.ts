import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startFakePayPal, type FakePayPal, type FakePayPalOrder } from "../../../scripts/fake-paypal.mjs";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { paypalAmountToMinor } from "../src/modules/payments/providers/paypal.js";
import { signUp } from "./signUp.js";

/**
 * PayPal (wallet, card and Pay with Crypto) end to end against a local fake of PayPal's API. The real client, webhook
 * check, capture rules, state machine and ledger run; only PayPal's servers are replaced.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `paypal-admin-${stamp}@lazaada.test`,
  seller: `paypal-seller-${stamp}@lazaada.test`,
  buyer: `paypal-buyer-${stamp}@lazaada.test`,
  other: `paypal-other-${stamp}@lazaada.test`,
};
const ENV = { PAYMENTS_LIVE: "true", ALLOW_GHS_WALLETS: "false", PAYPAL_CLIENT_ID: "vitest-client", PAYPAL_CLIENT_SECRET: "vitest-secret-value", PAYPAL_WEBHOOK_ID: "WH-VITEST", PAYPAL_CRYPTO_ENABLED: "true" };

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let other: ReturnType<typeof as>;
let sellerId = "";
let productId = "";
let paypal: FakePayPal;
let shop: Server;

beforeAll(async () => {
  shop = app.listen(0);
  await new Promise((resolve) => shop.once("listening", resolve));
  paypal = await startFakePayPal(0, {
    clientId: ENV.PAYPAL_CLIENT_ID, clientSecret: ENV.PAYPAL_CLIENT_SECRET, webhookId: ENV.PAYPAL_WEBHOOK_ID,
    shopUrl: `http://127.0.0.1:${(shop.address() as AddressInfo).port}`, sendWebhooks: false,
  });
  Object.assign(process.env, ENV, { PAYPAL_API_BASE_URL: paypal.url, FLASHCOIN_PAYMENTS_ENABLED: "false" });
  for (const name of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]) delete process.env[name];

  [admin, seller, buyer, other] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Pay Owner", phone: "(555) 234-5678", description: "Goods", name: `PayPal shop ${stamp}`, city: "Austin" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `PayPal item ${stamp}`, categoryId, price: "40.00", stock: 200 }).expect(201)).body.id;
});

afterEach(() => {
  Object.assign(paypal.state, { failCreate: 0, failRead: 0, failToken: 0, failVerify: 0, failCapture: 0, captureIssue: "", captureStatus: "COMPLETED", captureDelayMs: 0, captureThenDrop: false });
  Object.assign(process.env, ENV);
});

afterAll(async () => {
  const ids = (await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } })).map((u) => u.id);
  const orders = (await prisma.order.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((o) => o.id);
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.paymentWebhookEvent.deleteMany({ where: { provider: "PAYPAL", receivedAt: { gte: new Date(stamp) } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await new Promise<void>((resolve) => paypal.server.close(() => resolve()));
  await new Promise<void>((resolve) => shop.close(() => resolve()));
  for (const name of [...Object.keys(ENV), "PAYPAL_API_BASE_URL"]) delete process.env[name];
  process.env["ALLOW_GHS_WALLETS"] = "true";
  await prisma.$disconnect();
  redis.disconnect();
});

let clicks = 0;
const key = (): string => `paypal-click-${stamp}-${(clicks += 1)}`;
async function placeOrder(method: "paypal" | "paypal_crypto" | "cod" = "paypal"): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  return (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: method }).expect(201)).body.id as string;
}
interface Started { orderId: string; id: string; pp: FakePayPalOrder }
async function start(paypalMethod: "paypal" | "crypto" = "paypal", orderId?: string): Promise<Started> {
  const order = orderId ?? (await placeOrder(paypalMethod === "crypto" ? "paypal_crypto" : "paypal"));
  const res = await buyer("post", `/orders/${order}/payments`).send({ provider: "PAYPAL", paypalMethod, idempotencyKey: key() }).expect(201);
  return { orderId: order, id: res.body.id, pp: paypal.state.orders.get(res.body.providerReference)! };
}
const refresh = async (id: string) => (await buyer("post", `/payments/attempts/${id}/refresh`).expect(200)).body;
const attempt = (id: string) => prisma.paymentAttempt.findUniqueOrThrow({ where: { id } });
const payment = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { orderId } });
const ledger = (orderId: string) => prisma.financialLedgerEntry.count({ where: { orderId } });
const capturesOf = (o: FakePayPalOrder) => paypal.state.captures.filter((c) => c.id === o.id);
const overdue = (id: string) => prisma.paymentAttempt.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

describe("amounts", () => {
  it("reads PayPal's decimal text exactly and refuses anything else", () => {
    expect(paypalAmountToMinor("51.99")).toBe(5199n);
    expect(paypalAmountToMinor("45.9")).toBe(4590n);
    expect(paypalAmountToMinor("45")).toBe(4500n);
    expect(paypalAmountToMinor("0.07")).toBe(7n);
    for (const bad of ["51.999", "-1.00", "1e3", "1,000.00", "", " 1", 51.99, null, undefined]) expect(paypalAmountToMinor(bad)).toBeNull();
  });
});

describe("what checkout offers", () => {
  const ids = async () => (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods.map((m: { id: string }) => m.id);

  it("lists PayPal, and its crypto only when switched on, and neither when PayPal cannot work", async () => {
    expect(await ids()).toEqual(["paypal", "paypal_crypto", "flash", "cod"]);
    process.env["PAYPAL_CRYPTO_ENABLED"] = "false";
    expect(await ids()).toEqual(["paypal", "flash", "cod"]);
    delete process.env["PAYPAL_WEBHOOK_ID"];
    expect(await ids()).toEqual(["flash", "cod"]);
    Object.assign(process.env, ENV, { PAYMENTS_LIVE: "false" });
    expect(await ids()).toEqual(["flash", "cod"]);
  });

  it("takes no order on a method that cannot be paid", async () => {
    await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
    const order = (paymentMethod: string) => buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod });
    process.env["PAYPAL_CRYPTO_ENABLED"] = "false";
    expect((await order("paypal_crypto").expect(400)).body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
    delete process.env["PAYPAL_CLIENT_SECRET"];
    expect((await order("paypal").expect(400)).body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
    await prisma.cartItem.deleteMany({ where: { variant: { productId } } });
  });
});

describe("paying with PayPal or a card on PayPal's page", () => {
  it("creates an order for the exact total, collects only after approval, and books it once", async () => {
    const s = await start();
    const { body, headers } = paypal.state.created.at(-1)! as unknown as { body: Record<string, any>; headers: Record<string, string> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const row = await attempt(s.id);
    expect(body).toMatchObject({
      intent: "CAPTURE",
      purchase_units: [{ amount: { currency_code: "USD", value: "51.99" }, custom_id: s.id, invoice_id: row.internalReference }],
      payment_source: { paypal: { experience_context: { user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING", payment_method_preference: "IMMEDIATE_PAYMENT_REQUIRED" } } },
    });
    expect(body["processing_instruction"]).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("Mensah"); // the name is only sent for crypto
    expect(headers["paypal-request-id"]).toBeTruthy();
    const ctx = body["payment_source"].paypal.experience_context;
    expect(ctx.return_url).toMatch(new RegExp(`/pay/return\\?attempt=${s.id}$`));
    expect(ctx.cancel_url).toMatch(new RegExp(`/pay/return\\?attempt=${s.id}&cancelled=1$`));

    // not approved yet: nothing is collected, and the payment page is offered
    expect(await refresh(s.id)).toMatchObject({ status: "PENDING", paypalMethod: "paypal", stripeMethod: null, redirectUrl: expect.stringContaining("/checkoutnow") });
    expect(capturesOf(s.pp)).toHaveLength(0);

    s.pp.status = "APPROVED";
    expect(await refresh(s.id)).toMatchObject({ status: "SUCCEEDED", redirectUrl: null });
    expect(capturesOf(s.pp)).toEqual([{ id: s.pp.id, requestId: `${s.pp.id}-capture` }]);
    expect(await payment(s.orderId)).toMatchObject({ status: "PAID", verified: true, provider: "PAYPAL", method: "PAYPAL", providerReference: s.pp.id });
    expect(await ledger(s.orderId)).toBe(5);

    await refresh(s.id);
    expect(await paypal.webhook("PAYMENT.CAPTURE.COMPLETED", s.pp)).toBe(200);
    expect(await ledger(s.orderId)).toBe(5);
    expect(capturesOf(s.pp)).toHaveLength(1);
    const again = await buyer("post", `/orders/${s.orderId}/payments`).send({ provider: "PAYPAL", idempotencyKey: key() }).expect(409);
    expect(again.body.error.code).toBe("ALREADY_PAID");
  });

  it("collects from the callback when the customer approves and closes the browser", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    expect(await paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp)).toBe(200);
    expect((await attempt(s.id)).status).toBe("SUCCEEDED");
    expect((await payment(s.orderId)).status).toBe("PAID");
  });

  it("collects once when the customer's return and the callback arrive together", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    paypal.state.captureDelayMs = 300;
    // any of the three may be the one that collects; the others wait
    const [, b] = await Promise.all([refresh(s.id), paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp), refresh(s.id)]);
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
    expect([200, 500]).toContain(b); // 500 asks PayPal to deliver it again, in case the other request stops halfway
    expect(capturesOf(s.pp)).toHaveLength(1);
    expect((await payment(s.orderId)).status).toBe("PAID");
    expect(await ledger(s.orderId)).toBe(5);
  });

  it("belongs to one customer", async () => {
    const s = await start();
    await other("post", `/payments/attempts/${s.id}/refresh`).expect(404);
    await other("post", `/payments/attempts/${s.id}/cancel`).expect(404);
    await other("post", `/orders/${s.orderId}/payments`).send({ provider: "PAYPAL", idempotencyKey: key() }).expect(404);
  });

  it("hands back the same page instead of opening a second one", async () => {
    const s = await start();
    expect((await start("paypal", s.orderId)).id).toBe(s.id);
  });

  it("fails cleanly when the card is declined, and the customer can try again", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    paypal.state.captureIssue = "INSTRUMENT_DECLINED";
    expect(await refresh(s.id)).toMatchObject({ status: "FAILED", failure: { code: "INSTRUMENT_DECLINED", message: expect.stringMatching(/declined/) } });
    expect((await payment(s.orderId)).status).toBe("PENDING");
    paypal.state.captureIssue = "";
    const next = await start("paypal", s.orderId);
    expect(next.id).not.toBe(s.id);
    next.pp.status = "APPROVED";
    expect((await refresh(next.id)).status).toBe("SUCCEEDED");
  });
});

describe("nothing is collected that should not be", () => {
  it("a cancelled payment is never collected, even if the customer then approves the old page", async () => {
    const s = await start();
    expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(200)).body.status).toBe("CANCELLED");
    s.pp.status = "APPROVED";
    expect(await paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp)).toBe(200);
    await admin("post", `/admin/payments/attempts/${s.id}/reconcile`).expect(200);
    expect(capturesOf(s.pp)).toHaveLength(0);
    expect((await attempt(s.id)).status).toBe("CANCELLED");
  });

  it("an order whose total changed since the page was opened is not charged the old amount", async () => {
    const s = await start();
    await prisma.payment.update({ where: { orderId: s.orderId }, data: { amountMinor: 1000n } });
    s.pp.status = "APPROVED";
    expect(await refresh(s.id)).toMatchObject({ status: "CANCELLED", failure: { code: "ORDER_CHANGED" } });
    expect(capturesOf(s.pp)).toHaveLength(0);
  });

  it("an order someone already settled by hand is not charged again", async () => {
    const s = await start();
    await prisma.payment.update({ where: { orderId: s.orderId }, data: { status: "PAID" } });
    s.pp.status = "APPROVED";
    expect((await refresh(s.id)).status).toBe("CANCELLED");
    expect(capturesOf(s.pp)).toHaveLength(0);
  });

  it("a payment being collected cannot be cancelled", async () => {
    const s = await start();
    await prisma.paymentAttempt.update({ where: { id: s.id }, data: { captureStartedAt: new Date() } });
    expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(409)).body.error.code).toBe("PAYMENT_IN_FLIGHT");
  });

  it("money in the wrong amount or currency goes to review, where only an admin can accept it", async () => {
    for (const wrong of [{ collected: "1.00" }, { currency: "EUR" }]) {
      const s = await start();
      Object.assign(s.pp, wrong, { status: "APPROVED" });
      expect((await refresh(s.id)).status).toBe("UNDER_REVIEW");
      expect((await refresh(s.id)).status).toBe("UNDER_REVIEW"); // a page refresh does not wave it through
      expect(await paypal.webhook("PAYMENT.CAPTURE.COMPLETED", s.pp)).toBe(200);
      expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(200)).body.status).toBe("UNDER_REVIEW");
      expect((await payment(s.orderId)).status).toBe("PENDING");
      expect(await ledger(s.orderId)).toBe(0);
      const report = (await admin("get", "/admin/payments/reconciliation").expect(200)).body;
      expect(report.findings).toContainEqual(expect.objectContaining({ kind: "NEEDS_REVIEW", attemptId: s.id }));
    }
  });
});

describe("paying with crypto", () => {
  it("asks for PayPal's crypto page with the customer's name, and settles from PayPal's own collection", async () => {
    const s = await start("crypto");
    const { body } = paypal.state.created.at(-1)! as unknown as { body: Record<string, unknown> };
    expect(body).toMatchObject({
      intent: "CAPTURE",
      processing_instruction: "ORDER_COMPLETE_ON_PAYMENT_APPROVAL",
      payment_source: { crypto: { country_code: "US", name: { given_name: expect.stringMatching(/.+/), surname: expect.stringMatching(/.+/) }, experience_context: { locale: "en-US" } } },
    });
    paypal.take(s.pp, "COMPLETED");
    expect(await paypal.webhook("PAYMENT.CAPTURE.COMPLETED", s.pp)).toBe(200);
    expect(await attempt(s.id)).toMatchObject({ status: "SUCCEEDED" });
    expect(await payment(s.orderId)).toMatchObject({ status: "PAID", verified: true });
    expect((await admin("get", `/admin/invoices/${s.orderId}`).expect(200)).body.methodLabel).toBe("Crypto (PayPal)");
    expect(capturesOf(s.pp)).toHaveLength(0); // PayPal collects crypto itself; we never call capture
  });

  it("keeps waiting while PayPal checks the payment, however long that takes", async () => {
    const s = await start("crypto");
    paypal.take(s.pp, "PENDING");
    await overdue(s.id);
    expect(await refresh(s.id)).toMatchObject({ status: "PENDING", instructions: expect.stringMatching(/checking/) });
    expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(409)).body.error.code).toBe("PAYMENT_IN_FLIGHT");
    paypal.take(s.pp, "COMPLETED");
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
  });

  it("fails when PayPal declines it", async () => {
    const s = await start("crypto");
    paypal.take(s.pp, "DECLINED");
    expect(await paypal.webhook("PAYMENT.CAPTURE.DENIED", s.pp)).toBe(200);
    expect((await attempt(s.id)).status).toBe("FAILED");
  });

  it("sends coins that arrive after the customer gave up to review, never straight to paid", async () => {
    const s = await start("crypto");
    await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(200);
    paypal.take(s.pp, "COMPLETED");
    expect(await paypal.webhook("PAYMENT.CAPTURE.COMPLETED", s.pp)).toBe(200);
    expect((await attempt(s.id)).status).toBe("UNDER_REVIEW");
    expect((await payment(s.orderId)).status).toBe("PENDING");
    // an admin checks it and accepts it
    expect((await admin("post", `/admin/payments/attempts/${s.id}/reconcile`).expect(200)).body.status).toBe("SUCCEEDED");
    expect((await payment(s.orderId)).status).toBe("PAID");
  });

  it("if the coins arrived just before cancelling, the payment wins", async () => {
    const s = await start("crypto");
    paypal.take(s.pp, "COMPLETED");
    expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(200)).body.status).toBe("SUCCEEDED");
  });

  it("is not abandoned on our side while PayPal cannot say whether it was paid", async () => {
    const s = await start("crypto");
    paypal.state.failRead = 500;
    await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(503);
    expect((await attempt(s.id)).status).toBe("PENDING");
  });

  it("is refused while the switch is off", async () => {
    const orderId = await placeOrder();
    process.env["PAYPAL_CRYPTO_ENABLED"] = "false";
    const res = await buyer("post", `/orders/${orderId}/payments`).send({ provider: "PAYPAL", paypalMethod: "crypto", idempotencyKey: key() }).expect(409);
    expect(res.body.error.code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("switching from crypto to PayPal closes the first payment, so only one is ever open", async () => {
    const first = await start("crypto");
    const second = await start("paypal", first.orderId);
    expect((await attempt(first.id)).status).toBe("CANCELLED");
    expect(second.id).not.toBe(first.id);
    // and if the crypto was already paid, no second payment starts
    const third = await start("crypto");
    paypal.take(third.pp, "COMPLETED");
    await buyer("post", `/orders/${third.orderId}/payments`).send({ provider: "PAYPAL", idempotencyKey: key() }).expect(409);
    expect((await payment(third.orderId)).status).toBe("PAID");
  });
});

describe("callbacks", () => {
  const forged = (headers: Record<string, string>, body: unknown) => request(app).post("/api/v1/payments/webhooks/paypal").set(headers).send(body as object);
  const genuineLooking = {
    "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/cert", "paypal-transmission-id": "t",
    "paypal-transmission-sig": "made-up", "paypal-transmission-time": new Date().toISOString(),
  };

  it("refuses a forged one, stores nothing and changes nothing", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    const event = { id: `WH-FORGED-${stamp}`, event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: s.pp.id } };
    await forged({}, event).expect(400);
    await forged(genuineLooking, event).expect(400);
    for (const url of ["https://evil.example/cert", "https://paypal.com.evil.example/cert", "http://api.paypal.com/cert", "nonsense"]) {
      await forged({ ...genuineLooking, "paypal-cert-url": url }, event).expect(400);
    }
    expect(await prisma.paymentWebhookEvent.count({ where: { provider: "PAYPAL", eventId: event.id } })).toBe(0);
    expect((await attempt(s.id)).status).toBe("PENDING");
    expect(capturesOf(s.pp)).toHaveLength(0);
  });

  it("keeps only what identifies the payment, not the payer's details", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    await refresh(s.id);
    await paypal.webhook("PAYMENT.CAPTURE.COMPLETED", s.pp);
    const rows = await prisma.paymentWebhookEvent.findMany({ where: { provider: "PAYPAL", receivedAt: { gte: new Date(stamp) } } });
    const mine = rows.find((r) => JSON.stringify(r.payload).includes(s.pp.id));
    expect(Object.keys(mine?.payload as object).sort()).toEqual(["event_type", "id", "order_id", "resource_id", "status"]);
  });

  it("asks to be called again when PayPal cannot be reached, then settles", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    paypal.state.failVerify = 500;
    expect(await paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp)).toBe(500);
    paypal.state.failVerify = 0;
    paypal.state.failRead = 500;
    expect(await paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp)).toBe(500);
    paypal.state.failRead = 0;
    expect(await paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp)).toBe(200);
    expect((await payment(s.orderId)).status).toBe("PAID");
  });

  it("never believes an event's own claim", async () => {
    const s = await start();
    expect(await paypal.webhook("CHECKOUT.ORDER.APPROVED", s.pp)).toBe(200); // genuine, but PayPal says it is not approved
    expect((await attempt(s.id)).status).toBe("PENDING");
  });
});

describe("when PayPal misbehaves", () => {
  it("a lost answer to the capture is settled by asking again, without charging twice", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    paypal.state.captureThenDrop = true;
    await buyer("post", `/payments/attempts/${s.id}/refresh`).expect(502);
    expect((await payment(s.orderId)).status).toBe("PENDING");
    paypal.state.captureThenDrop = false;
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
    expect(capturesOf(s.pp)).toHaveLength(1);
    expect(await ledger(s.orderId)).toBe(5);
  });

  it("a server error while collecting is retried later, even after the time limit", async () => {
    const s = await start();
    s.pp.status = "APPROVED";
    paypal.state.failCapture = 503;
    await buyer("post", `/payments/attempts/${s.id}/refresh`).expect(502);
    paypal.state.failCapture = 0;
    await prisma.paymentAttempt.update({ where: { id: s.id }, data: { captureStartedAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 60_000) } });
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
  });

  it("fails the attempt when no payment page can be made, and never shows the credentials", async () => {
    const orderId = await placeOrder();
    paypal.state.failCreate = 500;
    await buyer("post", `/orders/${orderId}/payments`).send({ provider: "PAYPAL", idempotencyKey: key() }).expect(502);
    paypal.state.failCreate = 0;
    process.env["PAYPAL_CLIENT_SECRET"] = "wrong-secret-value";
    const res = await buyer("post", `/orders/${orderId}/payments`).send({ provider: "PAYPAL", idempotencyKey: key() }).expect(502);
    expect(res.body.error.message).toBe("PayPal payments are temporarily unavailable");
    expect(JSON.stringify(res.body)).not.toMatch(/wrong-secret|vitest-client/);
    Object.assign(process.env, ENV);
    expect((await start("paypal", orderId)).id).toBeTruthy();
  });

  it("replaces an access token PayPal dropped early", async () => {
    paypal.state.token = "revoked";
    const before = paypal.state.tokensIssued;
    const s = await start();
    expect(s.pp).toBeTruthy();
    expect(paypal.state.tokensIssued).toBe(before + 1);
  });

  it("an unpaid payment runs out of time, and the customer can start again", async () => {
    const s = await start();
    await overdue(s.id);
    expect((await refresh(s.id)).status).toBe("EXPIRED");
    expect((await start("paypal", s.orderId)).id).not.toBe(s.id);
  });
});

describe("admin", () => {
  it("shows PayPal's state and what is missing, never a value", async () => {
    const report = async () => (await admin("get", "/admin/payments/providers").expect(200)).body.providers.find((p: { provider: string }) => p.provider === "PAYPAL");
    expect(await report()).toMatchObject({ available: true, detail: expect.stringMatching(/sandbox.*Pay with Crypto is switched on/) });
    process.env["PAYPAL_ENV"] = "Live"; // not exactly "live", so still the sandbox
    expect((await report()).detail).toMatch(/sandbox/);
    delete process.env["PAYPAL_ENV"];
    delete process.env["PAYPAL_WEBHOOK_ID"];
    const off = await report();
    expect(off).toMatchObject({ available: false, detail: expect.stringMatching(/PAYPAL_WEBHOOK_ID/) });
    expect(JSON.stringify(off)).not.toContain(ENV.PAYPAL_CLIENT_SECRET);
  });

  it("a shop may not send an unpaid PayPal order", async () => {
    const s = await start();
    const shipment = await prisma.shipment.findFirstOrThrow({ where: { orderId: s.orderId } });
    expect((await seller("patch", `/seller/orders/${shipment.id}`).send({ status: "SHIPPED" }).expect(409)).body.error.code).toBe("PAYMENT_NOT_VERIFIED");
  });
});

describe("invoices", () => {
  const invoice = async (orderId: string) => (await admin("get", `/admin/invoices/${orderId}`).expect(200)).body;

  it("every payment has one, in order, whatever the method or state", async () => {
    const cod = await placeOrder("cod");
    const s = await start();
    const a = await invoice(cod);
    const b = await invoice(s.orderId);
    expect(a).toMatchObject({ number: expect.stringMatching(/^INV-\d{6,}$/), method: "COD", status: "PENDING", total: "51.99", paid: "0.00", balanceDue: "51.99", confirmation: "none" });
    expect(Number(b.number.slice(4))).toBeGreaterThan(Number(a.number.slice(4)));
    expect(await prisma.payment.count()).toBe((await admin("get", "/admin/invoices").expect(200)).body.total);

    s.pp.status = "APPROVED";
    await refresh(s.id);
    const paid = await invoice(s.orderId);
    expect(paid).toMatchObject({
      number: b.number, status: "PAID", paid: "51.99", balanceDue: "0.00", confirmation: "provider", providerReference: s.pp.id, transactionId: `CAP${s.pp.id}`,
      billTo: { name: "Ama Mensah", contact: emails.buyer, address: "1 Ring Rd, Austin, TX 78701" },
      lines: [{ title: `PayPal item ${stamp}`, shop: `PayPal shop ${stamp}`, qty: 1, unitPrice: "40.00", lineTotal: "40.00" }],
      subtotal: "40.00", shipping: "5.99", tax: "6.00", removed: "0.00",
    });
    expect(JSON.stringify(paid)).not.toContain("234-5678");
  });

  it("shows refunds, hand-recorded payments and cancelled orders truthfully", async () => {
    const cod = await placeOrder("cod");
    await admin("patch", `/admin/orders/${cod}/payment`).send({ status: "PAID", reference: `CASH-${stamp}` }).expect(200);
    expect(await invoice(cod)).toMatchObject({ status: "PAID", confirmation: "manual", reference: `CASH-${stamp}`, paid: "51.99" });
    await admin("patch", `/admin/orders/${cod}/payment`).send({ status: "REFUNDED", reference: `BACK-${stamp}` }).expect(200);
    expect(await invoice(cod)).toMatchObject({ status: "REFUNDED", refunded: "51.99", balanceDue: "0.00", refunds: [{ amount: "51.99", reference: `BACK-${stamp}` }] });

    const dropped = await placeOrder("cod");
    await buyer("post", `/orders/${dropped}/cancel`).expect(200);
    expect(await invoice(dropped)).toMatchObject({ status: "VOID", total: "0.00", removed: "51.99", balanceDue: "0.00", paid: "0.00" });
  });

  it("can be searched by number, filtered, and exported without full emails", async () => {
    const orderId = await placeOrder("cod");
    const { number } = await invoice(orderId);
    for (const q of [number, number.toLowerCase(), String(Number(number.slice(4)))]) {
      const found = (await admin("get", `/admin/invoices?q=${q}`).expect(200)).body.items;
      expect(found.map((i: { number: string }) => i.number)).toContain(number);
    }
    const paypalOnly = (await admin("get", "/admin/invoices?method=PAYPAL&status=PAID").expect(200)).body.items as { method: string; status: string }[];
    expect(paypalOnly.length).toBeGreaterThan(0);
    expect(paypalOnly.every((i) => i.method === "PAYPAL" && i.status === "PAID")).toBe(true);
    expect((await admin("get", "/admin/invoices?from=2001-01-01&to=2001-01-02").expect(200)).body.total).toBe(0);
    await admin("get", "/admin/invoices?from=2027-01-02&to=2027-01-01").expect(400);

    const csv = (await admin("get", `/admin/invoices/export.csv?q=${number}`).expect(200)).text;
    expect(csv).toContain(number);
    expect(csv).not.toContain(emails.buyer);
    expect(await prisma.adminAction.count({ where: { action: "GET /invoices/export.csv" } })).toBeGreaterThan(0);
  });

  it("prints the configured business details, and is closed to customers and shops", async () => {
    const orderId = await placeOrder("cod");
    process.env["INVOICE_BUSINESS_DETAILS"] = "Example LLC | 1 Main St";
    expect((await invoice(orderId)).from).toEqual(["Lazaada", "Example LLC", "1 Main St"]);
    delete process.env["INVOICE_BUSINESS_DETAILS"];
    expect((await invoice(orderId)).from).toEqual(["Lazaada"]);
    for (const who of [buyer, seller]) {
      await who("get", "/admin/invoices").expect(403);
      await who("get", `/admin/invoices/${orderId}`).expect(403);
    }
    await admin("get", "/admin/invoices/not-an-order").expect(404);
  });
});
