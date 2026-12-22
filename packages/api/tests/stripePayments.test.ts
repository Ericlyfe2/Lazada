import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { encodeForm, stripeSignature, verifyStripeSignature } from "../src/modules/payments/providers/stripe.js";
import { signUp } from "./signUp.js";

/**
 * Stripe card and stablecoin payments, end to end against a local fake of Stripe's API. The real client, the real
 * webhook verification, the real state machine and the real ledger run; only Stripe's servers are replaced.
 */
const app = createApp();
const stamp = Date.now();
const SECRET = "whsec_test_secret_for_vitest";
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `stripe-admin-${stamp}@lazaada.test`,
  seller: `stripe-seller-${stamp}@lazaada.test`,
  buyer: `stripe-buyer-${stamp}@lazaada.test`,
  other: `stripe-other-${stamp}@lazaada.test`,
};

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let other: ReturnType<typeof as>;
let sellerId = "";
let productId = "";

/* ------------------------------------------------------------------ *
 * A fake Stripe: Checkout Sessions create / retrieve / expire.
 * ------------------------------------------------------------------ */
interface FakeSession {
  id: string;
  url: string;
  status: "open" | "complete" | "expired";
  payment_status: "paid" | "unpaid";
  amount_total: number;
  currency: string;
  client_reference_id: string;
  intent: "processing" | "succeeded" | "requires_payment_method" | "canceled";
}
const sessions = new Map<string, FakeSession>();
const created: { form: URLSearchParams; headers: http.IncomingHttpHeaders }[] = [];
const expired: string[] = [];
let failCreate: number | null = null;
let failRetrieve = false;
let fake: http.Server;
let fakeBase = "";
let counter = 0;

const json = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}
const publicSession = (s: FakeSession) => ({
  id: s.id,
  url: s.status === "open" ? s.url : null,
  status: s.status,
  payment_status: s.payment_status,
  amount_total: s.amount_total,
  currency: s.currency,
  client_reference_id: s.client_reference_id,
  payment_intent: { id: `pi_${s.id}`, status: s.intent },
});

beforeAll(async () => {
  fake = http.createServer(async (req, res) => {
    const body = await readBody(req);
    if (req.headers.authorization !== "Bearer sk_test_fake_key") return json(res, 401, { error: { type: "invalid_request_error", message: "Invalid API Key provided: sk_test_***key" } });
    const url = new URL(req.url ?? "/", "http://fake");
    if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
      if (failCreate !== null) return json(res, failCreate, { error: { type: "api_error", message: "boom" } });
      const form = new URLSearchParams(body);
      created.push({ form, headers: req.headers });
      counter += 1;
      const id = `cs_test_${stamp}_${counter}`;
      const s: FakeSession = {
        id,
        url: `https://checkout.stripe.test/c/pay/${id}`,
        status: "open",
        payment_status: "unpaid",
        amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
        currency: form.get("line_items[0][price_data][currency]") ?? "",
        client_reference_id: form.get("client_reference_id") ?? "",
        intent: "requires_payment_method",
      };
      sessions.set(id, s);
      return json(res, 200, publicSession(s));
    }
    const m = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(url.pathname);
    const s = m ? sessions.get(m[1] ?? "") : undefined;
    if (!m || !s) return json(res, 404, { error: { type: "invalid_request_error", code: "resource_missing", message: "No such session" } });
    if (req.method === "GET") {
      if (failRetrieve) return json(res, 500, { error: { type: "api_error", message: "down" } });
      return json(res, 200, publicSession(s));
    }
    if (req.method === "POST" && m[2] === "/expire") {
      if (s.status !== "open") return json(res, 400, { error: { type: "invalid_request_error", message: "Only open sessions can be expired" } });
      s.status = "expired";
      expired.push(s.id);
      return json(res, 200, publicSession(s));
    }
    return json(res, 404, { error: { message: "nope" } });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  process.env["PAYMENTS_LIVE"] = "true";
  // This shop charges US dollars: the cedi wallets are off, as in production.
  process.env["ALLOW_GHS_WALLETS"] = "false";
  process.env["STRIPE_SECRET_KEY"] = "sk_test_fake_key";
  process.env["STRIPE_WEBHOOK_SECRET"] = SECRET;
  process.env["STRIPE_API_BASE_URL"] = fakeBase;
  delete process.env["STRIPE_CRYPTO_ENABLED"];
  for (const name of ["MTN_MOMO_SUBSCRIPTION_KEY", "MTN_MOMO_API_USER", "MTN_MOMO_API_KEY", "TELECEL_API_BASE_URL", "FLASH_API_BASE_URL"]) delete process.env[name];
  process.env["FLASHCOIN_PAYMENTS_ENABLED"] = "false";

  [admin, seller, buyer, other] = (await Promise.all([emails.admin, emails.seller, emails.buyer, emails.other].map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Card Owner", phone: "(555) 234-5678", description: "Card goods", name: `Card ${stamp}`, city: "Austin" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `Stripe item ${stamp}`, categoryId, price: "40.00", stock: 50 }).expect(201)).body.id;
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } });
  const orders = await prisma.order.findMany({ where: { userId: { in: users.map((u) => u.id) } }, select: { id: true } });
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders.map((o) => o.id) } } });
  await prisma.paymentWebhookEvent.deleteMany({ where: { receivedAt: { gte: new Date(stamp) } } });
  await prisma.order.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: users.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  await new Promise<void>((resolve) => fake.close(() => resolve()));
  for (const name of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_API_BASE_URL", "STRIPE_CRYPTO_ENABLED"]) delete process.env[name];
  process.env["ALLOW_GHS_WALLETS"] = "true";
  await prisma.$disconnect();
  redis.disconnect();
});

const key = (s: string): string => `${s}-${stamp}-0123456789`;
async function placeOrder(who: ReturnType<typeof as>, paymentMethod: "card" | "crypto" | "cod" = "card"): Promise<string> {
  await who("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await who("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  return (await who("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod }).expect(201)).body.id as string;
}
const initiate = (who: ReturnType<typeof as>, orderId: string, body: Record<string, unknown>) => who("post", `/orders/${orderId}/payments`).send(body);

/** Delivers a signed Stripe event, the way Stripe does. */
function deliver(event: Record<string, unknown>, opts: { secret?: string; at?: number; header?: string | null } = {}) {
  const raw = JSON.stringify(event);
  const t = opts.at ?? Math.floor(Date.now() / 1000);
  const header = opts.header !== undefined ? opts.header : `t=${t},v1=${stripeSignature(opts.secret ?? SECRET, t, raw)}`;
  const req = request(app).post("/api/v1/payments/webhooks/stripe").set("Content-Type", "application/json");
  if (header) req.set("Stripe-Signature", header);
  return req.send(raw);
}
let eventCounter = 0;
const evt = (type: string, sessionId: string, clientRef = "") => ({ id: `evt_${stamp}_${(eventCounter += 1)}`, type, data: { object: { id: sessionId, client_reference_id: clientRef } } });
const payInFake = (id: string, amount?: number): void => {
  const s = sessions.get(id)!;
  s.status = "complete";
  s.payment_status = "paid";
  s.intent = "succeeded";
  if (amount !== undefined) s.amount_total = amount;
};
const ledger = async (orderId: string) => (await prisma.financialLedgerEntry.findMany({ where: { orderId }, orderBy: { id: "asc" } })).map((e) => [e.type, Number(e.amountMinor)]);

describe("Stripe helpers", () => {
  it("encodes nested values the way Stripe expects", () => {
    expect(encodeForm({ mode: "payment", payment_method_types: ["card"], line_items: [{ quantity: 1, price_data: { currency: "usd" } }], skip: undefined })).toBe(
      "mode=payment&payment_method_types%5B0%5D=card&line_items%5B0%5D%5Bquantity%5D=1&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=usd",
    );
  });

  it("verifies the signature over the exact body, rejects stale or forged ones, and accepts a rolled secret", () => {
    const now = Date.now();
    const t = Math.floor(now / 1000);
    const body = '{"id":"evt_1"}';
    const good = stripeSignature("whsec_a", t, body);
    expect(verifyStripeSignature(body, `t=${t},v1=${good}`, "whsec_a", now)).toBe(true);
    expect(verifyStripeSignature(body, `t=${t},v1=deadbeef,v1=${good}`, "whsec_a", now)).toBe(true);
    expect(verifyStripeSignature(`${body} `, `t=${t},v1=${good}`, "whsec_a", now)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t},v1=${good}`, "whsec_b", now)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t - 301},v1=${stripeSignature("whsec_a", t - 301, body)}`, "whsec_a", now)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t + 301},v1=${stripeSignature("whsec_a", t + 301, body)}`, "whsec_a", now)).toBe(false);
    expect(verifyStripeSignature(body, null, "whsec_a", now)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t},v1=${good}`, null, now)).toBe(false);
    expect(verifyStripeSignature(body, "garbage", "whsec_a", now)).toBe(false);
  });
});

describe("what checkout offers", () => {
  it("lists card, and crypto only when Stripe's crypto option is switched on", async () => {
    try {
      let methods = (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods as { id: string; available: boolean; provider: string | null }[];
      expect(methods.map((m) => m.id)).toEqual(["card", "flash", "cod"]);
      expect(methods.find((m) => m.id === "card")).toMatchObject({ provider: "STRIPE", available: true });

      process.env["STRIPE_CRYPTO_ENABLED"] = "true";
      methods = (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods;
      expect(methods.map((m) => m.id)).toEqual(["card", "crypto", "flash", "cod"]);
      expect(methods.find((m) => m.id === "crypto")).toMatchObject({ provider: "STRIPE", available: true });
    } finally {
      delete process.env["STRIPE_CRYPTO_ENABLED"];
    }
  });

  it("offers neither while Stripe is unconfigured or the master switch is off", async () => {
    const saved = process.env["STRIPE_SECRET_KEY"];
    try {
      delete process.env["STRIPE_SECRET_KEY"];
      let ids = (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods.map((m: { id: string }) => m.id);
      expect(ids).toEqual(["flash", "cod"]);
      process.env["STRIPE_SECRET_KEY"] = saved ?? "";

      process.env["PAYMENTS_LIVE"] = "false";
      ids = (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods.map((m: { id: string }) => m.id);
      expect(ids).toEqual(["flash", "cod"]);
    } finally {
      process.env["STRIPE_SECRET_KEY"] = saved ?? "";
      process.env["PAYMENTS_LIVE"] = "true";
    }
  });
});

describe("taking an order on card or crypto", () => {
  it("refuses the order outright while Stripe cannot be used, so no unpayable order is created", async () => {
    await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
    const saved = process.env["STRIPE_SECRET_KEY"];
    try {
      delete process.env["STRIPE_SECRET_KEY"];
      const off = await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "card" }).expect(400);
      expect(off.body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
    } finally {
      process.env["STRIPE_SECRET_KEY"] = saved ?? "";
    }
    // crypto is refused while its switch is off, even though card works
    const noCrypto = await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "crypto" }).expect(400);
    expect(noCrypto.body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
    // nothing was ordered: the cart is untouched
    const cart = (await buyer("get", "/cart").expect(200)).body;
    expect(cart.itemCount).toBeGreaterThan(0);
    // clear it for the next test
    await prisma.cartItem.deleteMany({ where: { variant: { productId } } });
  });
});

describe("paying by card", () => {
  let orderId = "";
  let attemptId = "";
  let sessionId = "";
  let clientRef = "";

  it("creates a Stripe Checkout Session for the order total, and sends the customer to Stripe's page", async () => {
    orderId = await placeOrder(buyer);
    const order = (await buyer("get", `/orders/${orderId}`).expect(200)).body;
    expect(order.payment).toMatchObject({ method: "STRIPE", status: "PENDING" });

    const before = created.length;
    const res = await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("card1") }).expect(201);
    expect(res.body).toMatchObject({ provider: "STRIPE", status: "PENDING", amount: "51.99", stripeMethod: "card", phoneMasked: null, flash: null });
    expect(res.body.redirectUrl).toMatch(/^https:\/\/checkout\.stripe\.test\/c\/pay\/cs_test_/);
    attemptId = res.body.id;
    sessionId = res.body.providerReference;
    clientRef = res.body.internalReference;

    expect(created.length).toBe(before + 1);
    const { form, headers } = created[created.length - 1]!;
    expect(headers.authorization).toBe("Bearer sk_test_fake_key");
    expect(headers["idempotency-key"]).toBeTruthy();
    expect(form.get("mode")).toBe("payment");
    expect(form.get("payment_method_types[0]")).toBe("card");
    expect(form.get("payment_method_types[1]")).toBeNull();
    expect(form.get("line_items[0][price_data][currency]")).toBe("usd");
    // $40.00 item + $5.99 standard delivery, in cents, taken from the order and not from the browser.
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("5199");
    expect(form.get("client_reference_id")).toBe(clientRef);
    expect(form.get("metadata[attempt_id]")).toBe(attemptId);
    expect(form.get("metadata[order_id]")).toBe(orderId);
    expect(form.get("success_url")).toMatch(new RegExp(`/pay/return\\?attempt=${attemptId}$`));
    expect(form.get("cancel_url")).toMatch(new RegExp(`/pay/return\\?attempt=${attemptId}&cancelled=1$`));
    // Stripe closes the page before we give up on the attempt, and never sooner than its own 30-minute minimum.
    const expiresAt = Number(form.get("expires_at"));
    const attemptExpiry = new Date(res.body.expiresAt).getTime() / 1000;
    expect(expiresAt).toBeGreaterThan(Date.now() / 1000 + 30 * 60);
    expect(expiresAt).toBeLessThan(attemptExpiry);
  });

  it("shows the customer the same payment page if they come back, instead of creating a second", async () => {
    const before = created.length;
    const again = await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("card1-retry") }).expect(201);
    expect(again.body.id).toBe(attemptId);
    expect(created.length).toBe(before);
    // the very same click replayed is also the same attempt
    const replay = await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("card1") }).expect(201);
    expect(replay.body.id).toBe(attemptId);
  });

  it("does not let another customer see, pay or cancel it", async () => {
    await other("get", `/payments/attempts/${attemptId}`).expect(404);
    await other("post", `/payments/attempts/${attemptId}/refresh`).expect(404);
    await other("post", `/payments/attempts/${attemptId}/cancel`).expect(404);
    await initiate(other, orderId, { provider: "STRIPE", idempotencyKey: key("steal") }).expect(404);
  });

  it("refuses a webhook with no signature, a wrong one, or an old one, and changes nothing", async () => {
    payInFake(sessionId); // Stripe really has been paid, but the callbacks below are not from Stripe
    const e = evt("checkout.session.completed", sessionId, clientRef);
    await deliver(e, { header: null }).expect(400);
    await deliver(e, { secret: "whsec_someone_else" }).expect(400);
    await deliver(e, { at: Math.floor(Date.now() / 1000) - 3600 }).expect(400);
    await deliver(e, { header: "t=1,v1=00" }).expect(400);
    const row = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(row.status).toBe("PENDING");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
    // a forged request leaves nothing behind for a stranger to fill the table with
    expect(await prisma.paymentWebhookEvent.count({ where: { provider: "STRIPE", eventId: e.id } })).toBe(0);
    expect(await prisma.paymentWebhookEvent.count({ where: { provider: "STRIPE", signatureValid: false, receivedAt: { gte: new Date(stamp) } } })).toBe(0);
    // put the fake back to unpaid for the next test
    const s = sessions.get(sessionId)!;
    s.status = "open";
    s.payment_status = "unpaid";
    s.intent = "requires_payment_method";
  });

  it("never trusts a signed event's own claim: an unpaid session stays pending", async () => {
    const res = await deliver(evt("checkout.session.completed", sessionId, clientRef)).expect(200);
    expect(res.body).toMatchObject({ received: true });
    expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).status).toBe("PENDING");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
  });

  it("marks the order paid once Stripe confirms the session, writes the ledger once, and ignores a replay", async () => {
    payInFake(sessionId);
    const e = evt("checkout.session.completed", sessionId, clientRef);
    await deliver(e).expect(200);

    const attempt = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(attempt.status).toBe("SUCCEEDED");
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
    expect(payment).toMatchObject({ status: "PAID", verified: true, provider: "STRIPE", method: "STRIPE" });
    expect(payment.providerReference).toBe(sessionId);
    expect(await ledger(orderId)).toEqual([
      ["COLLECTION", 5199],
      ["COMMISSION", expect.any(Number)],
      ["DELIVERY_FEE", 599],
      ["TAX", 600],
      ["SELLER_PAYABLE", expect.any(Number)],
    ]);
    const entries = await ledger(orderId);
    expect((entries[0]![1] as number) - 600 - (entries[2]![1] as number) - (entries[1]![1] as number)).toBe(entries[4]![1]);

    // the exact same event again, and a second event for the same session: nothing is written twice
    const dup = await deliver(e).expect(200);
    expect(dup.body.duplicate).toBe(true);
    await deliver(evt("checkout.session.async_payment_succeeded", sessionId, clientRef)).expect(200);
    expect((await ledger(orderId)).length).toBe(5);
    expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).redirectUrl).not.toBeNull();
    // the attempt is finished, so the view no longer hands out a payment page
    const view = (await buyer("get", `/payments/attempts/${attemptId}`).expect(200)).body;
    expect(view).toMatchObject({ status: "SUCCEEDED", redirectUrl: null });
    expect(JSON.stringify(view)).not.toContain("sk_test");
  });

  it("refuses to start a second payment on an order that is already paid", async () => {
    const res = await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("after-paid") }).expect(409);
    expect(res.body.error.code).toBe("ALREADY_PAID");
  });

  it("shows the paid card payment on the receipt, confirmed by the provider", async () => {
    const receipt = (await buyer("get", `/orders/${orderId}/receipt`).expect(200)).body;
    expect(receipt.payment).toMatchObject({ method: "STRIPE", confirmation: "provider", reference: sessionId });
    expect(receipt.payment.methodLabel).toMatch(/Stripe/);
  });
});

describe("a customer who returns before the webhook arrives", () => {
  it("settles through the refresh call, which asks Stripe directly", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("refresh") }).expect(201)).body;
    expect((await buyer("post", `/payments/attempts/${a.id}/refresh`).expect(200)).body.status).toBe("PENDING");
    payInFake(a.providerReference);
    const done = (await buyer("post", `/payments/attempts/${a.id}/refresh`).expect(200)).body;
    expect(done.status).toBe("SUCCEEDED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PAID");
    // a webhook arriving after that finds nothing left to do
    await deliver(evt("checkout.session.completed", a.providerReference, a.internalReference)).expect(200);
    expect((await ledger(orderId)).length).toBe(5);
  });
});

describe("amount safety", () => {
  it("sends a payment for the wrong amount to review instead of marking the order paid", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("short") }).expect(201)).body;
    payInFake(a.providerReference, 100); // only $1.00 collected
    await deliver(evt("checkout.session.completed", a.providerReference, a.internalReference)).expect(200);
    const row = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: a.id }, include: { events: true } });
    expect(row.status).toBe("UNDER_REVIEW");
    expect(row.events.some((e) => JSON.stringify(e.detail).includes("amountMismatch"))).toBe(true);
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
    expect(await ledger(orderId)).toEqual([]);
  });

  it("sends a payment in another currency to review", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("eur") }).expect(201)).body;
    payInFake(a.providerReference);
    sessions.get(a.providerReference)!.currency = "eur";
    await deliver(evt("checkout.session.completed", a.providerReference, a.internalReference)).expect(200);
    expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("UNDER_REVIEW");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
  });
});

describe("paying with crypto (Stripe stablecoins)", () => {
  it("is refused while the crypto option is off", async () => {
    const orderId = await placeOrder(buyer, "card");
    const res = await initiate(buyer, orderId, { provider: "STRIPE", stripeMethod: "crypto", idempotencyKey: key("crypto-off") }).expect(409);
    expect(res.body.error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(await prisma.paymentAttempt.count({ where: { orderId } })).toBe(0);
  });

  it("asks Stripe for the crypto payment page only, and settles like any other verified payment", async () => {
    process.env["STRIPE_CRYPTO_ENABLED"] = "true";
    try {
      const orderId = await placeOrder(buyer, "crypto");
      const res = await initiate(buyer, orderId, { provider: "STRIPE", stripeMethod: "crypto", idempotencyKey: key("crypto-on") }).expect(201);
      expect(res.body).toMatchObject({ stripeMethod: "crypto", status: "PENDING" });
      expect(res.body.instructions).toMatch(/stablecoin/i);
      const { form } = created[created.length - 1]!;
      expect(form.get("payment_method_types[0]")).toBe("crypto");
      expect(form.get("payment_method_types[1]")).toBeNull();
      expect(form.get("line_items[0][price_data][currency]")).toBe("usd");

      // a stablecoin transfer is confirmed on-chain later: the session is complete but not yet paid
      const s = sessions.get(res.body.providerReference)!;
      s.status = "complete";
      s.intent = "processing";
      let polled = (await buyer("post", `/payments/attempts/${res.body.id}/refresh`).expect(200)).body;
      expect(polled.status).toBe("PENDING");
      expect(polled.instructions).toMatch(/confirming/i);
      expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");

      payInFake(res.body.providerReference);
      await deliver(evt("checkout.session.async_payment_succeeded", res.body.providerReference, res.body.internalReference)).expect(200);
      polled = (await buyer("get", `/payments/attempts/${res.body.id}`).expect(200)).body;
      expect(polled.status).toBe("SUCCEEDED");
      expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PAID");
    } finally {
      delete process.env["STRIPE_CRYPTO_ENABLED"];
    }
  });

  it("fails a stablecoin payment that Stripe reports as not completed", async () => {
    process.env["STRIPE_CRYPTO_ENABLED"] = "true";
    try {
      const orderId = await placeOrder(buyer, "crypto");
      const a = (await initiate(buyer, orderId, { provider: "STRIPE", stripeMethod: "crypto", idempotencyKey: key("crypto-fail") }).expect(201)).body;
      const s = sessions.get(a.providerReference)!;
      s.status = "complete";
      s.intent = "requires_payment_method";
      await deliver(evt("checkout.session.async_payment_failed", a.providerReference, a.internalReference)).expect(200);
      const row = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: a.id } });
      expect(row.status).toBe("FAILED");
      expect(row.failureCode).toBe("PAYMENT_FAILED");
      expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
    } finally {
      delete process.env["STRIPE_CRYPTO_ENABLED"];
    }
  });
});

describe("closing and switching payment pages", () => {
  it("cancelling closes the Stripe page, so it can no longer be paid", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("cancel") }).expect(201)).body;
    const res = (await buyer("post", `/payments/attempts/${a.id}/cancel`).expect(200)).body;
    expect(res).toMatchObject({ status: "CANCELLED", redirectUrl: null });
    expect(expired).toContain(a.providerReference);
    expect(sessions.get(a.providerReference)!.status).toBe("expired");
    // trying again is a new attempt on the same order, never a second order
    const next = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("cancel-2") }).expect(201)).body;
    expect(next.id).not.toBe(a.id);
    expect(next.status).toBe("PENDING");
  });

  it("if the customer paid just before cancelling, the payment wins and nothing is cancelled", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("race") }).expect(201)).body;
    payInFake(a.providerReference);
    const res = (await buyer("post", `/payments/attempts/${a.id}/cancel`).expect(200)).body;
    expect(res.status).toBe("SUCCEEDED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PAID");
  });

  it("switching from card to crypto closes the card page first", async () => {
    process.env["STRIPE_CRYPTO_ENABLED"] = "true";
    try {
      const orderId = await placeOrder(buyer);
      const card = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("sw-card") }).expect(201)).body;
      const crypto = (await initiate(buyer, orderId, { provider: "STRIPE", stripeMethod: "crypto", idempotencyKey: key("sw-crypto") }).expect(201)).body;
      expect(crypto.id).not.toBe(card.id);
      expect(crypto.stripeMethod).toBe("crypto");
      expect(sessions.get(card.providerReference)!.status).toBe("expired");
      expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: card.id } })).status).toBe("CANCELLED");
      expect(await prisma.paymentAttempt.count({ where: { orderId, status: { in: ["PENDING", "CREATED"] } } })).toBe(1);
    } finally {
      delete process.env["STRIPE_CRYPTO_ENABLED"];
    }
  });

  it("an expired Stripe page fails the attempt and leaves the order unpaid", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("exp") }).expect(201)).body;
    sessions.get(a.providerReference)!.status = "expired";
    await deliver(evt("checkout.session.expired", a.providerReference, a.internalReference)).expect(200);
    const row = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.status).toBe("FAILED");
    expect(row.failureCode).toBe("SESSION_EXPIRED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
  });
});

describe("when Stripe or the network misbehaves", () => {
  it("fails the attempt cleanly if Stripe is down, with no payment page and no stray open attempt", async () => {
    const orderId = await placeOrder(buyer);
    failCreate = 500;
    try {
      const res = await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("down") }).expect(502);
      expect(res.body.error.code).toBe("PROVIDER_ERROR");
    } finally {
      failCreate = null;
    }
    const attempts = await prisma.paymentAttempt.findMany({ where: { orderId } });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.status).toBe("FAILED");
    expect(attempts[0]!.redirectUrl).toBeNull();
    // and the customer can simply try again
    expect((await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("down-2") }).expect(201)).body.status).toBe("PENDING");
  });

  it("never shows a customer the key when Stripe rejects it", async () => {
    const saved = process.env["STRIPE_SECRET_KEY"];
    process.env["STRIPE_SECRET_KEY"] = "sk_test_wrong_key";
    try {
      const orderId = await placeOrder(buyer);
      const res = await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("badkey") }).expect(502);
      expect(JSON.stringify(res.body)).not.toMatch(/sk_test|Invalid API Key/);
      expect(res.body.error.message).toMatch(/temporarily unavailable/);
    } finally {
      process.env["STRIPE_SECRET_KEY"] = saved ?? "";
    }
  });

  it("answers 500 when it cannot verify with Stripe, so Stripe delivers the same event again, and then settles it", async () => {
    const orderId = await placeOrder(buyer);
    const a = (await initiate(buyer, orderId, { provider: "STRIPE", idempotencyKey: key("retry") }).expect(201)).body;
    payInFake(a.providerReference);
    const e = evt("checkout.session.completed", a.providerReference, a.internalReference);
    failRetrieve = true;
    try {
      const first = await deliver(e).expect(500);
      expect(first.body.retry).toBe(true);
    } finally {
      failRetrieve = false;
    }
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PENDING");
    // Stripe's retry is the same event id; it must be processed, not dismissed as a duplicate
    const second = await deliver(e).expect(200);
    expect(second.body.duplicate).toBe(false);
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PAID");
    expect((await ledger(orderId)).length).toBe(5);
  });

  it("acknowledges event types it does not use, and events for sessions it does not know", async () => {
    await deliver({ id: `evt_${stamp}_x1`, type: "customer.created", data: { object: { id: "cus_1" } } }).expect(200);
    const unknown = await deliver(evt("checkout.session.completed", "cs_test_unknown", "PAY-nope")).expect(200);
    expect(unknown.body.received).toBe(true);
  });

  it("refuses an unreadable body with a valid signature without throwing", async () => {
    const raw = "not json at all";
    const t = Math.floor(Date.now() / 1000);
    const res = await request(app)
      .post("/api/v1/payments/webhooks/stripe")
      .set("Content-Type", "application/json")
      .set("Stripe-Signature", `t=${t},v1=${stripeSignature(SECRET, t, raw)}`)
      .send(raw);
    expect([200, 400]).toContain(res.status);
  });
});

describe("admin view", () => {
  it("reports Stripe's state to admins, naming test mode and what is missing without printing a value", async () => {
    const res = await admin("get", "/admin/payments/providers").expect(200);
    const stripe = res.body.providers.find((p: { provider: string }) => p.provider === "STRIPE");
    expect(stripe).toMatchObject({ configured: true, available: true });
    expect(stripe.detail).toMatch(/test mode/);
    expect(stripe.detail).toMatch(/crypto/i);
    expect(JSON.stringify(res.body)).not.toContain("sk_test_fake_key");
    expect(JSON.stringify(res.body)).not.toContain(SECRET);

    const saved = process.env["STRIPE_WEBHOOK_SECRET"];
    try {
      delete process.env["STRIPE_WEBHOOK_SECRET"];
      const off = (await admin("get", "/admin/payments/providers").expect(200)).body.providers.find((p: { provider: string }) => p.provider === "STRIPE");
      expect(off).toMatchObject({ configured: false, available: false });
      expect(off.detail).toMatch(/STRIPE_WEBHOOK_SECRET/);
    } finally {
      process.env["STRIPE_WEBHOOK_SECRET"] = saved ?? "";
    }
  });
});
