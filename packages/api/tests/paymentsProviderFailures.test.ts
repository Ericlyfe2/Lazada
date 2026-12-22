import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { runPaymentsMaintenance } from "../src/jobs/paymentsMaintenance.js";
import { signUp } from "./signUp.js";

/**
 * SIMULATED provider failures (brief sections 19.3 and 19.4).
 *
 * Everything below runs against local fake servers that imitate the MTN Collections API and an aggregator-style
 * Telecel Cash API. The real client code, state machine and ledger run unchanged, but no real provider was contacted,
 * so none of this is live provider verification. Live sandbox runs stay BLOCKED until real credentials exist.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `pf-admin-${stamp}@lazaada.test`,
  seller: `pf-seller-${stamp}@lazaada.test`,
  buyer: `pf-buyer-${stamp}@lazaada.test`,
};

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let sellerId = "";
let productId = "";

/* ---------------------------- fake MTN + Telecel ---------------------------- */
type RtpMode = "accept" | "refuse" | "outage" | "stall-after-accept" | "stall-without-accept";
type StatusMode = "normal" | "outage" | "garbage";
const mtn = { token: 200, rtp: "accept" as RtpMode, status: "normal" as StatusMode };
const mtnStatus = new Map<string, { status: string; reason?: unknown }>();
type TelecelMode = "accept" | "outage" | "stall";
const telecel = { post: "accept" as TelecelMode, status: "normal" as "normal" | "outage" };
const telecelStatus = new Map<string, string>();
let telecelCount = 0;
let mtnRequestCount = 0;
let fake: http.Server;
let fakeBase = "";

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  fake = http.createServer((req, res) => {
    const url = req.url ?? "";
    req.resume();
    req.on("end", () => {
      // ---- MTN ----
      if (req.method === "POST" && url === "/collection/token/") {
        return mtn.token === 200 ? send(res, 200, { access_token: "tok", expires_in: 0 }) : send(res, mtn.token, { code: "UNAVAILABLE" });
      }
      if (req.method === "POST" && url === "/collection/v1_0/requesttopay") {
        mtnRequestCount += 1;
        const ref = req.headers["x-reference-id"] as string;
        if (mtn.rtp === "outage") return send(res, 500, { code: "INTERNAL_PROCESSING_ERROR", message: "provider is down" });
        if (mtn.rtp === "refuse") return send(res, 400, { code: "PAYER_NOT_FOUND", message: "payer not found" });
        if (mtn.rtp === "stall-without-accept") return; // never answers, never stores it
        mtnStatus.set(ref, { status: "PENDING" });
        if (mtn.rtp === "stall-after-accept") return; // stored, but the answer never arrives
        res.writeHead(202);
        return res.end();
      }
      const m = /^\/collection\/v1_0\/requesttopay\/(.+)$/.exec(url);
      if (req.method === "GET" && m) {
        if (mtn.status === "outage") return send(res, 503, { code: "SERVICE_UNAVAILABLE" });
        if (mtn.status === "garbage") {
          res.writeHead(200, { "content-type": "text/html" });
          return res.end("<html>gateway error</html>");
        }
        const found = mtnStatus.get(decodeURIComponent(m[1] ?? ""));
        if (!found) return send(res, 404, { code: "RESOURCE_NOT_FOUND" });
        return send(res, 200, { ...found, financialTransactionId: `fin-${(m[1] ?? "").slice(0, 8)}` });
      }
      // ---- Telecel aggregator ----
      if (req.method === "POST" && url === "/v1/collections") {
        if (telecel.post === "outage") return send(res, 503, { error: "UNAVAILABLE", message: "aggregator down" });
        if (telecel.post === "stall") return;
        telecelCount += 1;
        const id = `tel-${stamp}-${telecelCount}`;
        telecelStatus.set(id, "pending");
        return send(res, 202, { id, status: "pending", instructions: "Approve the Telecel Cash prompt." });
      }
      const t = /^\/v1\/collections\/(.+)$/.exec(url);
      if (req.method === "GET" && t) {
        if (telecel.status === "outage") return send(res, 502, { error: "BAD_GATEWAY" });
        const id = decodeURIComponent(t[1] ?? "");
        const s = telecelStatus.get(id);
        return s ? send(res, 200, { id, status: s, ...(s === "failed" ? { failure: { code: "DECLINED", message: "Customer declined" } } : {}) }) : send(res, 404, {});
      }
      return send(res, 404, { code: "NOT_FOUND" });
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  Object.assign(process.env, {
    PAYMENTS_LIVE: "true",
    PAYMENT_ATTEMPT_TTL_MINUTES: "15",
    PAYMENT_HTTP_TIMEOUT_MS: "300",
    MTN_MOMO_SUBSCRIPTION_KEY: "subscription-key",
    MTN_MOMO_API_USER: "api-user",
    MTN_MOMO_API_KEY: "api-key",
    MTN_MOMO_TARGET_ENV: "sandbox",
    MTN_MOMO_BASE_URL: fakeBase,
    TELECEL_API_BASE_URL: fakeBase,
    TELECEL_API_KEY: "telecel-key",
    TELECEL_API_SECRET: "telecel-secret",
    TELECEL_WEBHOOK_SECRET: "telecel-webhook-secret",
    FLASHCOIN_PAYMENTS_ENABLED: "false",
  });
  delete process.env["MTN_MOMO_CALLBACK_URL"];

  [admin, seller, buyer] = (await Promise.all([emails.admin, emails.seller, emails.buyer].map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Fail Owner", phone: "(555) 234-5678", description: "Failure goods", name: `Failures ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `Failure item ${stamp}`, categoryId, price: "40.00", stock: 60 }).expect(201)).body.id;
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
  fake.closeAllConnections();
  await new Promise<void>((resolve) => fake.close(() => resolve()));
  for (const name of ["PAYMENT_HTTP_TIMEOUT_MS", "TELECEL_API_BASE_URL", "TELECEL_API_KEY", "TELECEL_API_SECRET", "TELECEL_WEBHOOK_SECRET"]) delete process.env[name];
  await prisma.$disconnect();
  redis.disconnect();
});

let keySeq = 0;
const nextKey = (): string => `pf-${stamp}-${(keySeq += 1)}-0123456789`;

async function placeOrder(paymentMethod: "mtn" | "telecel" = "mtn"): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  return (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod }).expect(201)).body.id as string;
}
const pay = (orderId: string, provider: "MTN_MOMO" | "TELECEL_CASH", phone = provider === "MTN_MOMO" ? "0240000000" : "0201234567", key = nextKey()) =>
  buyer("post", `/orders/${orderId}/payments`).send({ provider, phone, idempotencyKey: key });

/** The one rule every failure test must keep: an unconfirmed payment never marks an order paid or writes money. */
async function expectUnpaid(orderId: string): Promise<void> {
  const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
  expect(payment.status).toBe("PENDING");
  expect(payment.verified).toBe(false);
  expect(payment.paidAt).toBeNull();
  expect(await prisma.financialLedgerEntry.count({ where: { orderId } })).toBe(0);
}
const attemptRow = (id: string) => prisma.paymentAttempt.findUniqueOrThrow({ where: { id } });
const reset = (): void => {
  mtn.token = 200;
  mtn.rtp = "accept";
  mtn.status = "normal";
  telecel.post = "accept";
  telecel.status = "normal";
};

describe("MTN MoMo failures (simulated provider)", () => {
  it("customer rejects the prompt: the attempt fails with the reason, the order stays unpaid, and they can try again", async () => {
    reset();
    const orderId = await placeOrder();
    const started = await pay(orderId, "MTN_MOMO").expect(201);
    mtnStatus.set(started.body.providerReference, { status: "FAILED", reason: "payer rejected" });
    const res = await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200);
    expect(res.body.status).toBe("FAILED");
    expect(res.body.failure).toMatchObject({ code: "MTN_FAILED", message: "payer rejected" });
    await expectUnpaid(orderId);
    // A failed attempt does not lock the order: a fresh one is allowed.
    await pay(orderId, "MTN_MOMO").expect(201);
  });

  it("insufficient funds is reported as a failure with the provider's reason and writes no money", async () => {
    reset();
    const orderId = await placeOrder();
    const started = await pay(orderId, "MTN_MOMO").expect(201);
    mtnStatus.set(started.body.providerReference, { status: "FAILED", reason: { code: "NOT_ENOUGH_FUNDS", message: "NOT_ENOUGH_FUNDS" } });
    const res = await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200);
    expect(res.body.status).toBe("FAILED");
    expect(res.body.failure.message).toBe("NOT_ENOUGH_FUNDS");
    await expectUnpaid(orderId);
  });

  it("a prompt MTN reports as timed out is a failure, not a payment", async () => {
    reset();
    const orderId = await placeOrder();
    const started = await pay(orderId, "MTN_MOMO").expect(201);
    mtnStatus.set(started.body.providerReference, { status: "TIMEOUT" });
    const res = await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200);
    expect(res.body.status).toBe("FAILED");
    await expectUnpaid(orderId);
  });

  it("an MTN number the provider does not know is refused before any money moves", async () => {
    reset();
    mtn.rtp = "refuse";
    const orderId = await placeOrder();
    const res = await pay(orderId, "MTN_MOMO").expect(502);
    expect(res.body.error.code).toBe("PROVIDER_ERROR");
    expect(res.body.error.message).toBe("payer not found");
    expect((await attemptRow(res.body.error.details.attemptId)).status).toBe("FAILED");
    await expectUnpaid(orderId);
  });

  it("provider outage while signing in: attempt fails cleanly, nothing is left live, and a retry works once MTN is back", async () => {
    reset();
    mtn.token = 500;
    const orderId = await placeOrder();
    const down = await pay(orderId, "MTN_MOMO").expect(502);
    expect((await attemptRow(down.body.error.details.attemptId)).status).toBe("FAILED");
    await expectUnpaid(orderId);
    mtn.token = 200;
    const back = await pay(orderId, "MTN_MOMO").expect(201);
    expect(back.body.status).toBe("PENDING");
  });

  it("provider outage while requesting the payment: attempt fails with a readable error", async () => {
    reset();
    mtn.rtp = "outage";
    const orderId = await placeOrder();
    const res = await pay(orderId, "MTN_MOMO").expect(502);
    expect(res.body.error.message).toBe("provider is down");
    const attempt = await attemptRow(res.body.error.details.attemptId);
    expect(attempt).toMatchObject({ status: "FAILED", failureCode: "INTERNAL_PROCESSING_ERROR" });
    await expectUnpaid(orderId);
  });

  it("no answer to the charge request is NOT a failure: the attempt stays open so a second prompt cannot double-charge", async () => {
    reset();
    mtn.rtp = "stall-after-accept"; // MTN stored the request and may have sent the prompt, but never replied in time
    const orderId = await placeOrder();
    const before = mtnRequestCount;
    const res = await pay(orderId, "MTN_MOMO").expect(201);
    expect(res.body.status).toBe("PENDING");
    expect(res.body.providerReference).toEqual(expect.any(String));
    expect(res.body.instructions).toMatch(/could not confirm/i);
    await expectUnpaid(orderId);

    // A retry is refused while the first charge is unresolved.
    mtn.rtp = "accept";
    const second = await pay(orderId, "MTN_MOMO").expect(409);
    expect(second.body.error.code).toBe("ATTEMPT_IN_PROGRESS");
    expect(mtnRequestCount).toBe(before + 1);

    // The customer approves on their phone; the status check finds it and the order is paid exactly once.
    mtnStatus.set(res.body.providerReference, { status: "SUCCESSFUL" });
    const settled = await buyer("post", `/payments/attempts/${res.body.id}/refresh`).expect(200);
    expect(settled.body.status).toBe("SUCCEEDED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PAID");
    expect(await prisma.financialLedgerEntry.count({ where: { orderId, type: "COLLECTION" } })).toBe(1);
  });

  it("no answer and MTN never received it: the status check says so and the attempt closes as failed", async () => {
    reset();
    mtn.rtp = "stall-without-accept";
    const orderId = await placeOrder();
    const res = await pay(orderId, "MTN_MOMO").expect(201);
    expect(res.body.status).toBe("PENDING");
    mtn.rtp = "accept";
    const checked = await buyer("post", `/payments/attempts/${res.body.id}/refresh`).expect(200);
    expect(checked.body.status).toBe("FAILED");
    expect(checked.body.failure.code).toBe("MTN_NOT_FOUND");
    await expectUnpaid(orderId);
  });

  it("status check failure leaves the attempt PENDING (never failed) and recovers when the provider returns", async () => {
    reset();
    const orderId = await placeOrder();
    const started = await pay(orderId, "MTN_MOMO").expect(201);
    mtnStatus.set(started.body.providerReference, { status: "SUCCESSFUL" });

    mtn.status = "outage";
    const down = await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(502);
    expect(down.body.error.code).toBe("PROVIDER_ERROR");
    mtn.status = "garbage";
    await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(502);
    expect((await attemptRow(started.body.id)).status).toBe("PENDING");
    await expectUnpaid(orderId);

    mtn.status = "normal";
    const ok = await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200);
    expect(ok.body.status).toBe("SUCCEEDED");
  });

  it("missing callback: the scheduled run settles a paid-but-silent attempt, and leaves an outage alone", async () => {
    reset();
    const orderId = await placeOrder();
    const started = await pay(orderId, "MTN_MOMO").expect(201);
    await prisma.paymentAttempt.update({ where: { id: started.body.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    mtnStatus.set(started.body.providerReference, { status: "SUCCESSFUL" });

    mtn.status = "outage";
    await runPaymentsMaintenance();
    expect((await attemptRow(started.body.id)).status).toBe("PENDING");
    await expectUnpaid(orderId);

    mtn.status = "normal";
    const out = await runPaymentsMaintenance();
    expect(out.reconciled.settled).toBeGreaterThanOrEqual(1);
    expect((await attemptRow(started.body.id)).status).toBe("SUCCEEDED");
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId } })).status).toBe("PAID");
  });
});

describe("cancelling while a payment is pending (recovery drill)", () => {
  it("refuses to cancel while a prompt is open, then allows it once the payment has failed", async () => {
    reset();
    const orderId = await placeOrder();
    const started = await pay(orderId, "MTN_MOMO").expect(201);
    const refused = await buyer("post", `/orders/${orderId}/cancel`).expect(409);
    expect(refused.body.error.code).toBe("PAYMENT_IN_PROGRESS");
    expect((await prisma.shipment.findMany({ where: { orderId } })).every((s) => s.status === "PROCESSING")).toBe(true);

    mtnStatus.set(started.body.providerReference, { status: "FAILED", reason: "payer rejected" });
    await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200);
    await buyer("post", `/orders/${orderId}/cancel`).expect(200);
    expect((await prisma.shipment.findMany({ where: { orderId } })).every((s) => s.status === "CANCELLED")).toBe(true);
  });

  it("will not start a payment for a cancelled order, so money can never arrive for goods that went back on sale", async () => {
    reset();
    const orderId = await placeOrder();
    await buyer("post", `/orders/${orderId}/cancel`).expect(200);
    const res = await pay(orderId, "MTN_MOMO").expect(409);
    expect(res.body.error.code).toBe("ORDER_NOT_PAYABLE");
    expect(await prisma.paymentAttempt.count({ where: { orderId } })).toBe(0);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
    expect(payment).toMatchObject({ status: "VOID", verified: false, paidAt: null });
    expect(await prisma.financialLedgerEntry.count({ where: { orderId } })).toBe(0);
  });

  it("a refresh or a replayed click during payment never creates a second charge or second ledger row", async () => {
    reset();
    const orderId = await placeOrder();
    const key = nextKey();
    const before = mtnRequestCount;
    const first = await pay(orderId, "MTN_MOMO", "0240000000", key).expect(201);
    const again = await pay(orderId, "MTN_MOMO", "0240000000", key).expect(201); // the page was refreshed and the click replayed
    expect(again.body.id).toBe(first.body.id);
    expect(mtnRequestCount).toBe(before + 1);
    mtnStatus.set(first.body.providerReference, { status: "SUCCESSFUL" });
    await Promise.all([1, 2, 3].map(() => buyer("post", `/payments/attempts/${first.body.id}/refresh`).expect(200)));
    expect(await prisma.financialLedgerEntry.count({ where: { orderId, type: "COLLECTION" } })).toBe(1);
  });
});

describe("Telecel Cash failures (simulated aggregator, not Telecel-direct)", () => {
  const sign = (body: string): string => createHmac("sha256", "telecel-webhook-secret").update(body).digest("hex");
  const callback = (body: Record<string, unknown>, signature?: string) => {
    const raw = JSON.stringify(body);
    return request(app)
      .post("/api/v1/payments/webhooks/telecel")
      .set("content-type", "application/json")
      .set("x-signature", signature ?? sign(raw))
      .send(raw);
  };

  it("completes a payment through a signed callback that is re-verified with the aggregator", async () => {
    reset();
    const orderId = await placeOrder("telecel");
    const started = await pay(orderId, "TELECEL_CASH").expect(201);
    expect(started.body).toMatchObject({ provider: "TELECEL_CASH", status: "PENDING", providerReference: expect.stringMatching(/^tel-/) });
    expect(started.body.providerLabel).toMatch(/Telecel/);
    await expectUnpaid(orderId);

    // A signed callback that claims success is only a hint while the aggregator still says pending.
    await callback({ reference: started.body.internalReference, id: started.body.providerReference, status: "successful" }).expect(200);
    expect((await attemptRow(started.body.id)).status).toBe("PENDING");
    await expectUnpaid(orderId);

    telecelStatus.set(started.body.providerReference, "successful");
    await callback({ reference: started.body.internalReference, id: started.body.providerReference, status: "successful", nonce: 2 }).expect(200);
    expect((await attemptRow(started.body.id)).status).toBe("SUCCEEDED");
    expect(await prisma.financialLedgerEntry.count({ where: { orderId, type: "COLLECTION" } })).toBe(1);
  });

  it("customer receives the prompt but never approves: it stays unpaid and ends as expired", async () => {
    reset();
    const orderId = await placeOrder("telecel");
    const started = await pay(orderId, "TELECEL_CASH").expect(201);
    expect((await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200)).body.status).toBe("PENDING");
    await prisma.paymentAttempt.update({ where: { id: started.body.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    await runPaymentsMaintenance();
    expect((await attemptRow(started.body.id)).status).toBe("EXPIRED");
    await expectUnpaid(orderId);
  });

  it("customer declines: failure reason is kept and the order is not paid", async () => {
    reset();
    const orderId = await placeOrder("telecel");
    const started = await pay(orderId, "TELECEL_CASH").expect(201);
    telecelStatus.set(started.body.providerReference, "failed");
    const res = await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(200);
    expect(res.body.status).toBe("FAILED");
    expect(res.body.failure).toMatchObject({ code: "DECLINED", message: "Customer declined" });
    await expectUnpaid(orderId);
  });

  it("aggregator unavailable: the customer gets a clear error, the attempt fails, nothing is charged", async () => {
    reset();
    telecel.post = "outage";
    const orderId = await placeOrder("telecel");
    const res = await pay(orderId, "TELECEL_CASH").expect(502);
    expect(res.body.error.message).toBe("aggregator down");
    expect((await attemptRow(res.body.error.details.attemptId)).status).toBe("FAILED");
    await expectUnpaid(orderId);
  });

  it("aggregator never answers: the attempt fails, and a late signed success goes to manual review instead of paid", async () => {
    reset();
    telecel.post = "stall";
    const orderId = await placeOrder("telecel");
    const res = await pay(orderId, "TELECEL_CASH").expect(502);
    const attemptId = res.body.error.details.attemptId as string;
    const attempt = await attemptRow(attemptId);
    expect(attempt.status).toBe("FAILED");
    await expectUnpaid(orderId);

    // The customer approved anyway and the aggregator later reports success, referencing our own reference.
    telecel.post = "accept";
    const lateId = `tel-late-${stamp}`;
    telecelStatus.set(lateId, "successful");
    await callback({ reference: attempt.internalReference, id: lateId, status: "successful" }).expect(200);
    expect((await attemptRow(attemptId)).status).toBe("UNDER_REVIEW");
    await expectUnpaid(orderId);
  });

  it("status check outage keeps a Telecel attempt pending and does not fail it", async () => {
    reset();
    const orderId = await placeOrder("telecel");
    const started = await pay(orderId, "TELECEL_CASH").expect(201);
    telecel.status = "outage";
    await buyer("post", `/payments/attempts/${started.body.id}/refresh`).expect(502);
    expect((await attemptRow(started.body.id)).status).toBe("PENDING");
    await expectUnpaid(orderId);
  });

  it("an unsigned or wrongly signed callback never changes money", async () => {
    reset();
    const orderId = await placeOrder("telecel");
    const started = await pay(orderId, "TELECEL_CASH").expect(201);
    telecelStatus.set(started.body.providerReference, "successful");
    const forged = { reference: started.body.internalReference, id: started.body.providerReference, status: "successful" };
    await callback(forged, "0".repeat(64)).expect(401);
    expect((await attemptRow(started.body.id)).status).toBe("PENDING");
    await expectUnpaid(orderId);
  });
});
