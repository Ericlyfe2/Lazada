import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { convertMinor, parseScaledRate, placeholderEmail } from "@lazaada/shared";
import { startFakePaystack, type FakePaystack, type FakeTransaction } from "../../../scripts/fake-paystack.mjs";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { pauseFor, parsePaystack, paystackSignature, paystackSignatureV1, verifyPaystackSignature } from "../src/modules/payments/providers/paystack.js";
import { runPaymentsMaintenance } from "../src/jobs/paymentsMaintenance.js";
import { recoverMissedPayments } from "../src/modules/payments/service.js";
import { signUp } from "./signUp.js";

/**
 * Paystack end to end against a local fake of its API: cards and mobile money, charged in Ghana cedis for a shop that
 * prices in dollars. The real client, conversion, signature checks, state machine and ledger run.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `paystack-admin-${stamp}@lazaada.test`,
  seller: `paystack-seller-${stamp}@lazaada.test`,
  buyer: `paystack-buyer-${stamp}@lazaada.test`,
  other: `paystack-other-${stamp}@lazaada.test`,
};
const KEY = "sk_test_vitest_paystack_key";
const RATE = "12.345678";
const ENV = { PAYMENTS_LIVE: "true", ALLOW_GHS_WALLETS: "false", PAYSTACK_SECRET_KEY: KEY, PAYSTACK_CURRENCY: "GHS" };

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let other: ReturnType<typeof as>;
let sellerId = "";
let productId = "";
let paystack: FakePaystack;
let shop: Server;

/** Makes this the newest GHS rate, whatever other tests or the seed left behind. */
const setRate = async (rate: string, at = new Date(Date.now() + 1000)): Promise<void> => {
  await prisma.fxRate.deleteMany({ where: { source: "paystack-test" } });
  await prisma.fxRate.create({ data: { base: "USD", quote: "GHS", rateScaled: parseScaledRate(rate), source: "paystack-test", fetchedAt: at } });
};

beforeAll(async () => {
  shop = app.listen(0);
  await new Promise((resolve) => shop.once("listening", resolve));
  paystack = await startFakePaystack(0, { secretKey: KEY, currencies: ["GHS", "USD"], shopUrl: `http://127.0.0.1:${(shop.address() as AddressInfo).port}` });
  Object.assign(process.env, ENV, { PAYSTACK_API_BASE_URL: paystack.url, FLASHCOIN_PAYMENTS_ENABLED: "false" });
  for (const name of ["STRIPE_SECRET_KEY", "PAYPAL_CLIENT_ID"]) delete process.env[name];
  await setRate(RATE);

  [admin, seller, buyer, other] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Pay Owner", phone: "(555) 234-5678", description: "Goods", name: `Paystack shop ${stamp}`, city: "Austin" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `Paystack item ${stamp}`, categoryId, price: "40.00", stock: 200 }).expect(201)).body.id;
});

afterEach(async () => {
  Object.assign(paystack.state, { failInitialize: 0, failVerify: 0, failList: 0, listed: [] });
  delete process.env["PAYSTACK_WEBHOOK_SECRET"];
  Object.assign(process.env, ENV);
  await setRate(RATE);
});

afterAll(async () => {
  const ids = (await prisma.user.findMany({ where: { OR: [{ email: { in: Object.values(emails) } }, { email: placeholderEmail(`+1555${String(stamp).slice(-7)}`) }] }, select: { id: true } })).map((u) => u.id);
  const orders = (await prisma.order.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((o) => o.id);
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.paymentWebhookEvent.deleteMany({ where: { provider: "PAYSTACK", receivedAt: { gte: new Date(stamp) } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.fxRate.deleteMany({ where: { source: "paystack-test" } });
  await new Promise<void>((resolve) => paystack.server.close(() => resolve()));
  await new Promise<void>((resolve) => shop.close(() => resolve()));
  for (const name of [...Object.keys(ENV), "PAYSTACK_API_BASE_URL"]) delete process.env[name];
  process.env["ALLOW_GHS_WALLETS"] = "true";
  await prisma.$disconnect();
  redis.disconnect();
});

let clicks = 0;
const key = (): string => `paystack-click-${stamp}-${(clicks += 1)}`;
const CHARGE = convertMinor(5199n, parseScaledRate(RATE)); // $51.99 at the test rate, in pesewas
const addToCart = () => buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
const order = (paymentMethod = "paystack") => buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod });
async function placeOrder(paymentMethod = "paystack"): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await addToCart();
  const placed = (await order(paymentMethod).expect(201)).body;
  const cedis = paymentMethod === "paystack" && process.env["PAYSTACK_CURRENCY"] === "GHS";
  expect(placed.settlementNote).toMatch(cedis ? /charged in Ghana cedis by Paystack/ : /charged in US dollars/);
  return placed.id as string;
}
interface Started { orderId: string; id: string; t: FakeTransaction }
async function start(orderId?: string): Promise<Started> {
  const id = orderId ?? (await placeOrder());
  const res = await buyer("post", `/orders/${id}/payments`).send({ provider: "PAYSTACK", idempotencyKey: key() }).expect(201);
  return { orderId: id, id: res.body.id, t: paystack.state.transactions.get(res.body.providerReference)! };
}
const refresh = async (id: string) => (await buyer("post", `/payments/attempts/${id}/refresh`).expect(200)).body;
const attempt = (id: string) => prisma.paymentAttempt.findUniqueOrThrow({ where: { id } });
const payment = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { orderId } });
const ledger = (orderId: string) => prisma.financialLedgerEntry.findMany({ where: { orderId } });
const methods = async () => (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods as { id: string; chargedIn?: unknown; description: string }[];
const health = async () => (await admin("get", "/admin/payments/providers").expect(200)).body.providers.find((p: { provider: string }) => p.provider === "PAYSTACK");

describe("signatures", () => {
  const body = '{"event":"charge.success"}';
  const head = (h: Record<string, string>) => (name: string) => h[name] ?? null;

  it("accepts only an exact match made with the secret key", () => {
    const cfg = { secretKey: "sk_a", webhookSecret: null };
    const good = paystackSignature("sk_a", body);
    expect(verifyPaystackSignature(cfg, body, head({ "x-paystack-signature": good }))).toBe(true);
    for (const h of [{}, { "x-paystack-signature": "" }, { "x-paystack-signature": "00" }, { "x-paystack-signature": paystackSignature("sk_b", body) }]) {
      expect(verifyPaystackSignature(cfg, body, head(h as Record<string, string>))).toBe(false);
    }
    expect(verifyPaystackSignature(cfg, `${body} `, head({ "x-paystack-signature": good }))).toBe(false);
  });

  it("with a signing secret, accepts only the timed signature, fresh, from any listed key", () => {
    const cfg = { secretKey: "sk_a", webhookSecret: "whsec_a" };
    const now = Date.now();
    const t = Math.floor(now / 1000);
    const sig = (secret: string, at: number) => `t=${at},v1=k0:${"0".repeat(128)},v1=k1:${paystackSignatureV1(secret, at, body)}`;
    const check = (h: Record<string, string>) => verifyPaystackSignature(cfg, body, head(h), now);
    expect(check({ "paystack-signature": sig("whsec_a", t) })).toBe(true);
    expect(check({ "paystack-signature": sig("whsec_b", t) })).toBe(false);
    expect(check({ "paystack-signature": sig("whsec_a", t - 301) })).toBe(false);
    expect(check({ "paystack-signature": `v1=k1:${paystackSignatureV1("whsec_a", t, body)}` })).toBe(false);
    expect(check({ "x-paystack-signature": paystackSignature("sk_a", body) })).toBe(false); // the older kind no longer counts
    expect(check({ "paystack-signature": "garbage" })).toBe(false);
  });

  it("reads how long to wait from either form of the rate-limit header", () => {
    const now = 1_800_000_000_000;
    expect(pauseFor("12", now)).toBe(12_000);
    expect(pauseFor(String(now / 1000 + 20), now)).toBe(20_000);
    expect(pauseFor("99999", now)).toBe(120_000);
    expect(pauseFor(undefined, now)).toBe(30_000);
    expect(pauseFor("soon", now)).toBe(30_000);
  });
});

describe("transaction ids", () => {
  it("keeps every digit of a 64-bit id, and leaves other numbers alone", () => {
    expect(parsePaystack('{"data":{"id":18446744073709551615,"amount":40333,"customer":{"id" : 181873746}}}')).toEqual({ data: { id: "18446744073709551615", amount: 40333, customer: { id: 181873746 } } });
  });
});

describe("what checkout offers", () => {
  it("offers Paystack in cedis with the rate it will charge at", async () => {
    const m = (await methods()).find((x) => x.id === "paystack");
    expect(m).toMatchObject({ chargedIn: { currency: "GHS", rateScaled: parseScaledRate(RATE).toString() }, description: expect.stringMatching(/Ghana cedis/) });
  });

  it("is not offered without a recent, believable rate, and tells the admin why", async () => {
    for (const [rate, at, why] of [
      [RATE, new Date(Date.now() - 37 * 3_600_000), /36 hours/],
      ["1", undefined, /cannot be right/],
      ["1234", undefined, /cannot be right/],
    ] as const) {
      // an old rate is only the newest one if nothing newer is stored
      const kept = await prisma.fxRate.findMany({ where: { quote: "GHS", source: { not: "paystack-test" }, fetchedAt: { gt: at ?? new Date(0) } } });
      if (at) await prisma.fxRate.deleteMany({ where: { id: { in: kept.map((k) => k.id) } } });
      await setRate(rate, at);
      try {
        expect((await methods()).map((m) => m.id)).toEqual(["flash", "cod"]);
        expect(await health()).toMatchObject({ available: false, detail: expect.stringMatching(why) });
        await addToCart();
        expect((await order().expect(400)).body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
      } finally {
        if (at) await prisma.fxRate.createMany({ data: kept });
        await prisma.cartItem.deleteMany({ where: { variant: { productId } } });
      }
    }
  });

  it("is off with no key, the public key, or a currency the shop cannot convert, and never shows a key", async () => {
    for (const [change, why] of [[{ PAYSTACK_SECRET_KEY: "" }, /PAYSTACK_SECRET_KEY/], [{ PAYSTACK_SECRET_KEY: "pk_test_oops_public" }, /public key/], [{ PAYSTACK_CURRENCY: "NGN" }, /GHS or USD/]] as const) {
      Object.assign(process.env, ENV, change);
      expect((await methods()).map((m) => m.id)).toEqual(["flash", "cod"]);
      const h = await health();
      expect(h).toMatchObject({ available: false, detail: expect.stringMatching(why) });
      expect(JSON.stringify(h)).not.toMatch(/oops_public|vitest_paystack/);
    }
    Object.assign(process.env, ENV);
    expect((await health()).detail).toMatch(/test mode.*Ghana cedis/);
  });

  it("takes a restricted key only with the webhook signing secret, and knows its test mode", async () => {
    try {
      Object.assign(process.env, ENV, { PAYSTACK_SECRET_KEY: "rk_test_vitest_restricted" });
      delete process.env["PAYSTACK_WEBHOOK_SECRET"];
      expect(await health()).toMatchObject({ available: false, detail: expect.stringMatching(/PAYSTACK_WEBHOOK_SECRET/) });
      process.env["PAYSTACK_WEBHOOK_SECRET"] = "whsec_vitest";
      const h = await health();
      expect(h).toMatchObject({ available: true, detail: expect.stringMatching(/test mode/) });
      expect(JSON.stringify(h)).not.toMatch(/vitest_restricted|whsec_vitest/);
    } finally {
      delete process.env["PAYSTACK_WEBHOOK_SECRET"];
      Object.assign(process.env, ENV);
    }
  });
});

describe("paying", () => {
  it("charges the converted amount, settles the order in dollars, and books it once", async () => {
    const s = await start();
    expect(paystack.state.created.at(-1)).toMatchObject({ email: emails.buyer, amount: CHARGE.toString(), currency: "GHS", metadata: expect.stringContaining(s.id), reference: s.t.reference, callback_url: expect.stringMatching(new RegExp(`/pay/return\\?attempt=${s.id}$`)) });
    expect(await refresh(s.id)).toMatchObject({ status: "PENDING", amount: "51.99", charge: { currency: "GHS", amount: (Number(CHARGE) / 100).toFixed(2), rate: RATE }, redirectUrl: expect.stringContaining("/page/") });

    paystack.pay(s.t);
    expect(await paystack.webhook(s.t)).toBe(200);
    expect(await payment(s.orderId)).toMatchObject({ status: "PAID", verified: true, provider: "PAYSTACK", method: "PAYSTACK", amountMinor: 5199n });
    const entries = await ledger(s.orderId);
    expect(entries.map((e) => e.type).sort()).toEqual(["COLLECTION", "COMMISSION", "DELIVERY_FEE", "SELLER_PAYABLE", "TAX"]);
    expect(entries.find((e) => e.type === "COLLECTION")).toMatchObject({ amountMinor: 5199n, currency: "USD" });

    expect(await paystack.webhook(s.t)).toBe(200);
    await refresh(s.id);
    expect(await ledger(s.orderId)).toHaveLength(5);
    // no screen may say this was charged in dollars
    const note = `Total $51.99, charged in GHS ${(Number(CHARGE) / 100).toFixed(2)} by Paystack.`;
    expect((await buyer("get", `/orders/${s.orderId}`).expect(200)).body.settlementNote).toBe(note);
    expect((await buyer("get", `/orders/${s.orderId}/receipt`).expect(200)).body.settlementNote).toBe(note);
    const invoice = (await admin("get", `/admin/invoices/${s.orderId}`).expect(200)).body;
    expect(invoice).toMatchObject({ methodLabel: "Paystack", total: "51.99", transactionId: String(s.t.id), charge: { currency: "GHS", amount: (Number(CHARGE) / 100).toFixed(2), rate: RATE } });
  });

  it("keeps the amount it started with when the rate moves before the customer pays", async () => {
    const s = await start();
    await setRate("20");
    expect((await start(s.orderId)).id).toBe(s.id); // the same page comes back
    paystack.pay(s.t);
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
    expect(await attempt(s.id)).toMatchObject({ chargeMinor: CHARGE, chargeCurrency: "GHS" });
  });

  it("settles when the customer returns before the callback", async () => {
    const s = await start();
    paystack.pay(s.t);
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
  });

  it("accepts Paystack's own fee on top, and nothing else that differs", async () => {
    const withFee = await start();
    Object.assign(withFee.t, { status: "success", amount: withFee.t.requested + 1100, fees: 1100 });
    expect((await refresh(withFee.id)).status).toBe("SUCCEEDED");
    expect((await payment(withFee.orderId)).amountMinor).toBe(5199n);

    for (const wrong of [{ amount: 100 }, { amount: Number(CHARGE) + 5 }, { amount: Number(CHARGE) - 1 }, { amount: 5199, currency: "USD" }, { amount: Number(CHARGE) + 50, fees: 10 }]) {
      const s = await start();
      Object.assign(s.t, { status: "success" }, wrong);
      expect((await refresh(s.id)).status).toBe("UNDER_REVIEW");
      expect((await payment(s.orderId)).status).toBe("PENDING");
      expect(await ledger(s.orderId)).toHaveLength(0);
    }
  });

  it("a refused card is not the end: they can pay on the same page or cancel", async () => {
    const s = await start();
    s.t.status = "failed";
    expect(await refresh(s.id)).toMatchObject({ status: "PENDING", instructions: expect.stringMatching(/did not go through/) });
    paystack.pay(s.t);
    expect((await refresh(s.id)).status).toBe("SUCCEEDED");
    const c = await start();
    c.t.status = "failed";
    expect((await buyer("post", `/payments/attempts/${c.id}/cancel`).expect(200)).body.status).toBe("CANCELLED");
  });

  it("charges dollars as they are for an account that can, from two dollars up", async () => {
    process.env["PAYSTACK_CURRENCY"] = "USD";
    expect((await methods()).find((m) => m.id === "paystack")?.chargedIn).toBeUndefined();
    const s = await start();
    expect(paystack.state.created.at(-1)).toMatchObject({ amount: "5199", currency: "USD" });
    paystack.pay(s.t);
    expect(await refresh(s.id)).toMatchObject({ status: "SUCCEEDED", charge: null });

    const small = await placeOrder("cod");
    await prisma.payment.update({ where: { orderId: small }, data: { amountMinor: 199n } });
    const res = await buyer("post", `/orders/${small}/payments`).send({ provider: "PAYSTACK", idempotencyKey: key() }).expect(409);
    expect(res.body.error.message).toMatch(/USD 2\.00/);
  });

  it("belongs to one customer, and needs a real email address", async () => {
    const s = await start();
    await other("post", `/payments/attempts/${s.id}/refresh`).expect(404);
    await other("post", `/orders/${s.orderId}/payments`).send({ provider: "PAYSTACK", idempotencyKey: key() }).expect(404);

    const before = paystack.state.created.length;
    await addToCart();
    await prisma.user.update({ where: { email: emails.buyer }, data: { email: placeholderEmail(`+1555${String(stamp).slice(-7)}`) } });
    try {
      const res = await order().expect(400);
      expect(res.body.error.message).toMatch(/needs an email address/);
    } finally {
      await prisma.user.update({ where: { email: placeholderEmail(`+1555${String(stamp).slice(-7)}`) }, data: { email: emails.buyer } });
      await prisma.cartItem.deleteMany({ where: { variant: { productId } } });
    }
    expect(paystack.state.created.length).toBe(before);
  });
});

describe("giving up and late money", () => {
  it("money that arrives after a cancel goes to review until an admin accepts it", async () => {
    const s = await start();
    expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(200)).body.status).toBe("CANCELLED");
    paystack.pay(s.t);
    expect(await paystack.webhook(s.t)).toBe(200);
    expect((await attempt(s.id)).status).toBe("UNDER_REVIEW");
    expect((await payment(s.orderId)).status).toBe("PENDING");
    expect((await admin("post", `/admin/payments/attempts/${s.id}/reconcile`).expect(200)).body.status).toBe("SUCCEEDED");
    expect((await payment(s.orderId)).status).toBe("PAID");
  });

  it("if it was paid just before the cancel, the payment wins", async () => {
    const s = await start();
    paystack.pay(s.t);
    expect((await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(200)).body.status).toBe("SUCCEEDED");
  });

  it("is not given up while Paystack is processing it, or cannot be asked", async () => {
    const s = await start();
    s.t.status = "processing";
    await prisma.paymentAttempt.update({ where: { id: s.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect((await refresh(s.id)).status).toBe("PENDING");
    await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(409);
    paystack.state.failVerify = 500;
    await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(503);
    paystack.state.failVerify = 0;
    // a day later it is no longer believed to be on its way
    s.t.createdAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect((await refresh(s.id)).status).toBe("EXPIRED");
  });

  it("a returned payment is not accepted", async () => {
    const s = await start();
    s.t.status = "reversed";
    expect(await refresh(s.id)).toMatchObject({ status: "FAILED", failure: { code: "PAYMENT_REVERSED" } });
  });
});

describe("callbacks", () => {
  it("refuses a forged one and stores nothing", async () => {
    const s = await start();
    paystack.pay(s.t);
    for (const signature of [null, "00", paystackSignature("sk_test_someone_else", "x")]) expect(await paystack.webhook(s.t, { signature })).toBe(400);
    expect((await attempt(s.id)).status).toBe("PENDING");
    const rows = await prisma.paymentWebhookEvent.findMany({ where: { provider: "PAYSTACK", receivedAt: { gte: new Date(stamp) } } });
    expect(rows.some((r) => JSON.stringify(r.payload).includes(s.t.reference))).toBe(false);
  });

  it("never believes the event itself: Paystack must confirm it", async () => {
    const s = await start();
    expect(await paystack.webhook({ ...s.t, status: "success" })).toBe(200);
    expect((await attempt(s.id)).status).toBe("PENDING");
  });

  it("works with a webhook signing secret, and then refuses the older signature", async () => {
    process.env["PAYSTACK_WEBHOOK_SECRET"] = "whsec_vitest";
    const s = await start();
    paystack.pay(s.t);
    expect(await paystack.webhook(s.t)).toBe(400);
    const t = Math.floor(Date.now() / 1000);
    expect(await paystack.webhook(s.t, { signature: null, headers: (body) => ({ "paystack-signature": `t=${t},v1=k1:${paystackSignatureV1("whsec_vitest", t, body)}` }) })).toBe(200);
    expect((await payment(s.orderId)).status).toBe("PAID");
  });

  it("keeps no customer details, and ignores events it does not use", async () => {
    const s = await start();
    expect(await paystack.webhook(s.t, { event: "transfer.success" })).toBe(200);
    expect((await attempt(s.id)).status).toBe("PENDING");
    paystack.pay(s.t);
    await paystack.webhook(s.t);
    const rows = await prisma.paymentWebhookEvent.findMany({ where: { provider: "PAYSTACK", receivedAt: { gte: new Date(stamp) } } });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toMatch(/@|last4|"4081"|"customer"|"authorization"/); // the whole value: 4081 can turn up inside a random id
  });

  it("asks to be called again when Paystack cannot be reached, then settles", async () => {
    const s = await start();
    paystack.pay(s.t);
    paystack.state.failVerify = 500;
    expect(await paystack.webhook(s.t)).toBe(500);
    paystack.state.failVerify = 0;
    expect(await paystack.webhook(s.t)).toBe(200);
    expect((await payment(s.orderId)).status).toBe("PAID");
  });
});

describe("looking back for payments nobody told us about", () => {
  it("finds money paid after a cancel or a time-out when the callback never came, and sends it to review", async () => {
    await recoverMissedPayments(); // earlier tests leave paid pages behind on purpose
    const cancelled = await start();
    await buyer("post", `/payments/attempts/${cancelled.id}/cancel`).expect(200);
    const late = await start();
    await prisma.paymentAttempt.update({ where: { id: late.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect((await refresh(late.id)).status).toBe("EXPIRED");
    const open = await start();
    const unpaid = await start();
    for (const s of [cancelled, late, open]) paystack.pay(s.t); // and no webhook at all

    const run = await runPaymentsMaintenance();
    expect(run.recovered).toBe(3);
    expect((await attempt(cancelled.id)).status).toBe("UNDER_REVIEW");
    expect((await attempt(late.id)).status).toBe("UNDER_REVIEW");
    expect((await payment(late.orderId)).status).toBe("PENDING");
    expect((await payment(open.orderId)).status).toBe("PAID"); // still open, so simply paid
    expect((await attempt(unpaid.id)).status).toBe("PENDING");

    expect((await recoverMissedPayments()).recovered).toBe(0); // nothing left to find
    expect(await ledger(open.orderId)).toHaveLength(5);
  });

  it("reads every page, and leaves other sales on the same account alone", async () => {
    const extra = Array.from({ length: 150 }, (_, i) => `elsewhere-${stamp}-${i}`);
    const model = [...paystack.state.transactions.values()][0]!;
    for (const reference of extra) paystack.state.transactions.set(reference, { ...model, reference, status: "success", createdAt: new Date().toISOString() });
    try {
      const r = await recoverMissedPayments();
      expect(r).toMatchObject({ recovered: 0, unknown: 0, complete: true });
      expect(paystack.state.listed).toEqual([1, 2]);
    } finally {
      for (const reference of extra) paystack.state.transactions.delete(reference);
    }
  });

  it("does not stop the daily run when Paystack is down", async () => {
    paystack.state.failList = 500;
    expect((await runPaymentsMaintenance()).recovered).toBe(0);
  });
});

describe("when Paystack refuses or slows us down", () => {
  it("shows no key when the key is wrong, and fails cleanly", async () => {
    const orderId = await placeOrder();
    process.env["PAYSTACK_SECRET_KEY"] = "sk_test_wrong_one";
    const res = await buyer("post", `/orders/${orderId}/payments`).send({ provider: "PAYSTACK", idempotencyKey: key() }).expect(502);
    expect(res.body.error.message).toBe("Paystack payments are temporarily unavailable");
    expect(JSON.stringify(res.body)).not.toContain("wrong_one");
    Object.assign(process.env, ENV);
    expect((await start(orderId)).id).toBeTruthy();
  });

  // last: the pause it causes is real time
  it("a rate limit never reads as unpaid: it stops asking, waits, and then settles", async () => {
    const s = await start();
    paystack.pay(s.t);
    await prisma.paymentAttempt.update({ where: { id: s.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    paystack.state.failVerify = 429;
    expect((await refresh(s.id)).status).toBe("PENDING");
    const asked = paystack.state.verified;
    paystack.state.failVerify = 0;
    expect((await refresh(s.id)).status).toBe("PENDING"); // still inside the window, so Paystack is not asked
    expect(await paystack.webhook(s.t)).toBe(500); // please deliver again
    await buyer("post", `/payments/attempts/${s.id}/cancel`).expect(409);
    expect(paystack.state.verified).toBe(asked);
    await new Promise((r) => setTimeout(r, 2100));
    expect(await paystack.webhook(s.t)).toBe(200);
    expect((await payment(s.orderId)).status).toBe("PAID");
  });
});
