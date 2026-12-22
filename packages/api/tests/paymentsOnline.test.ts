import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `online-admin-${stamp}@lazaada.test`,
  seller: `online-seller-${stamp}@lazaada.test`,
  buyer: `online-buyer-${stamp}@lazaada.test`,
  other: `online-other-${stamp}@lazaada.test`,
};

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let other: ReturnType<typeof as>;

let sellerId = "";
let productId = "";
let categoryId = "";

/* ------------------------------------------------------------------ *
 * A local fake MTN Collections API. Tests point MTN_MOMO_BASE_URL at it,
 * so the real client, the real state machine and the real ledger run.
 * ------------------------------------------------------------------ */
type FakeStatus = "PENDING" | "SUCCESSFUL" | "FAILED";
const statusByReference = new Map<string, FakeStatus>();
const calls: { method: string; path: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
let fake: http.Server;
let fakeBase = "";
let requestToPayCount = 0;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

beforeAll(async () => {
  fake = http.createServer(async (req, res) => {
    const body = await readBody(req);
    calls.push({ method: req.method ?? "GET", path: req.url ?? "", headers: req.headers, body });

    if (req.method === "POST" && req.url === "/collection/token/") {
      return json(res, 200, { access_token: "fake-access-token", expires_in: 3600 });
    }
    if (req.method === "POST" && req.url === "/collection/v1_0/requesttopay") {
      requestToPayCount += 1;
      const reference = req.headers["x-reference-id"];
      if (typeof reference !== "string") return json(res, 400, { code: "MISSING_REFERENCE" });
      statusByReference.set(reference, "PENDING");
      res.writeHead(202);
      return res.end();
    }
    const statusMatch = /^\/collection\/v1_0\/requesttopay\/(.+)$/.exec(req.url ?? "");
    if (req.method === "GET" && statusMatch) {
      const reference = decodeURIComponent(statusMatch[1] ?? "");
      const status = statusByReference.get(reference);
      if (!status) return json(res, 404, { code: "RESOURCE_NOT_FOUND" });
      return json(res, 200, { status, financialTransactionId: `fin-${reference.slice(0, 8)}`, reason: status === "FAILED" ? "payer rejected" : null });
    }
    return json(res, 404, { code: "NOT_FOUND" });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  process.env["PAYMENTS_LIVE"] = "true";
  process.env["PAYMENT_ATTEMPT_TTL_MINUTES"] = "15";
  process.env["MTN_MOMO_SUBSCRIPTION_KEY"] = "subscription-key";
  process.env["MTN_MOMO_API_USER"] = "api-user";
  process.env["MTN_MOMO_API_KEY"] = "api-key";
  process.env["MTN_MOMO_TARGET_ENV"] = "sandbox";
  process.env["MTN_MOMO_BASE_URL"] = fakeBase;
  delete process.env["MTN_MOMO_CALLBACK_URL"];
  // Telecel and Flashcoin stay unconfigured for the main flow.
  for (const name of ["TELECEL_API_BASE_URL", "TELECEL_API_KEY", "TELECEL_API_SECRET", "TELECEL_WEBHOOK_SECRET", "FLASH_API_BASE_URL", "FLASH_ADDRESS", "FLASH_PRICE_SOURCE_URL"]) {
    delete process.env[name];
  }
  process.env["FLASHCOIN_PAYMENTS_ENABLED"] = "false";

  [admin, seller, buyer, other] = (await Promise.all([emails.admin, emails.seller, emails.buyer, emails.other].map(signUp))).map(as) as [
    typeof admin, typeof admin, typeof admin, typeof admin,
  ];
  for (const who of [admin, seller, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });

  categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Online Owner", phone: "(555) 234-5678", description: "Online goods", name: `Online ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `Online item ${stamp}`, categoryId, price: "40.00", stock: 20 }).expect(201)).body.id;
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
  await prisma.$disconnect();
  redis.disconnect();
});

/** Places one order for a buyer and returns its id. */
async function placeOrder(who: ReturnType<typeof as>, paymentMethod: "mtn" | "cod" | "flash" = "mtn", qty = 1): Promise<string> {
  await who("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await who("post", "/cart/items").send({ productId, qty }).expect(201);
  const res = await who("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod }).expect(201);
  return res.body.id as string;
}

const key = (s: string): string => `${s}-${stamp}-0123456789`;
const initiate = (who: ReturnType<typeof as>, orderId: string, body: Record<string, unknown>) =>
  who("post", `/orders/${orderId}/payments`).send(body);

/* Order used across the main MTN lifecycle. */
let orderA = "";
let orderB = "";
let orderC = "";
let orderD = "";
let attemptA = "";
let attemptB = "";
let attemptD = "";
let referenceA = "";
let referenceB = "";
let referenceD = "";

describe("payment options", () => {
  it("offers exactly the three wallet methods, marks Flashcoin disabled with a reason, and always offers pay on delivery", async () => {
    const { body } = await request(app).get("/api/v1/payments/methods").expect(200);
    expect(body.live).toBe(true);
    const ids = body.methods.map((m: { id: string }) => m.id);
    expect(ids).toEqual(["mtn", "telecel", "flash", "cod", "momo"]);

    const mtn = body.methods.find((m: { id: string }) => m.id === "mtn");
    expect(mtn).toMatchObject({ provider: "MTN_MOMO", online: true, available: true, disabledReason: null });
    const telecel = body.methods.find((m: { id: string }) => m.id === "telecel");
    expect(telecel).toMatchObject({ provider: "TELECEL_CASH", online: true, available: false });
    expect(telecel.disabledReason).toMatch(/TELECEL_API_BASE_URL/);
    const flash = body.methods.find((m: { id: string }) => m.id === "flash");
    expect(flash).toMatchObject({ provider: "FLASH", online: true, available: false });
    expect(flash.disabledReason).toMatch(/Flashcoin/i);
    for (const id of ["cod", "momo"]) {
      expect(body.methods.find((m: { id: string }) => m.id === id)).toMatchObject({ online: false, available: true });
    }
  });

  it("refuses every online provider while the master switch is off", async () => {
    process.env["PAYMENTS_LIVE"] = "false";
    try {
      const methods = await request(app).get("/api/v1/payments/methods").expect(200);
      expect(methods.body.live).toBe(false);
      for (const m of methods.body.methods.filter((m: { online: boolean }) => m.online)) {
        expect(m.available).toBe(false);
        expect(m.disabledReason).toMatch(/PAYMENTS_LIVE/);
      }
      orderC = await placeOrder(buyer, "mtn");
      const refused = await initiate(buyer, orderC, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("off") }).expect(409);
      expect(refused.body.error.code).toBe("PROVIDER_UNAVAILABLE");
      expect(await prisma.paymentAttempt.count({ where: { orderId: orderC } })).toBe(0);
    } finally {
      process.env["PAYMENTS_LIVE"] = "true";
    }
  });
});

describe("MTN collection lifecycle", () => {
  it("starts a request-to-pay for the server-side order amount, not a client amount", async () => {
    orderA = await placeOrder(buyer, "mtn");
    const res = await initiate(buyer, orderA, { provider: "MTN_MOMO", phone: "024 000 0000", idempotencyKey: key("a") }).expect(201);
    expect(res.body).toMatchObject({ orderId: orderA, provider: "MTN_MOMO", status: "PENDING", amount: "51.99", flash: null });
    expect(res.body.providerLabel).toBe("MTN Mobile Money");
    expect(res.body.phoneMasked).toBe("024 ••• 00");
    expect(JSON.stringify(res.body)).not.toContain("233240000000");
    attemptA = res.body.id;
    referenceA = res.body.providerReference;

    const sent = calls.find((c) => c.method === "POST" && c.path === "/collection/v1_0/requesttopay");
    expect(sent).toBeDefined();
    expect(sent?.headers["x-target-environment"]).toBe("sandbox");
    expect(sent?.headers["ocp-apim-subscription-key"]).toBe("subscription-key");
    expect(sent?.headers.authorization).toBe(`Bearer fake-access-token`);
    const payload = JSON.parse(sent?.body ?? "{}") as Record<string, unknown>;
    expect(payload).toMatchObject({ amount: "51.99", currency: "GHS", externalId: expect.any(String) });
    expect((payload["payer"] as Record<string, unknown>)["partyId"]).toBe("233240000000");
    // The order's payment record now names the provider but is still unverified and unpaid.
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: orderA } });
    expect(payment).toMatchObject({ method: "MTN_MOMO", provider: "MTN_MOMO", status: "PENDING", verified: false });
  });

  it("returns the same attempt for a repeated click and never charges twice", async () => {
    const before = requestToPayCount;
    const res = await initiate(buyer, orderA, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("a") }).expect(201);
    expect(res.body.id).toBe(attemptA);
    expect(requestToPayCount).toBe(before);
  });

  it("refuses to reuse an idempotency key on another order", async () => {
    orderB = await placeOrder(buyer, "mtn");
    const res = await initiate(buyer, orderB, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("a") }).expect(409);
    expect(res.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("refuses a second live attempt while one is in progress", async () => {
    const res = await initiate(buyer, orderA, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("a2") }).expect(409);
    expect(res.body.error.code).toBe("ATTEMPT_IN_PROGRESS");
    expect(res.body.error.details.attemptId).toBe(attemptA);
  });

  it("refuses a number that is not on the chosen network", async () => {
    const res = await initiate(buyer, orderC, { provider: "MTN_MOMO", phone: "0201234567", idempotencyKey: key("badphone") }).expect(400);
    expect(res.body.error.code).toBe("INVALID_PHONE");
    expect(res.body.error.message).toMatch(/MTN/);
    expect(await prisma.paymentAttempt.count({ where: { orderId: orderC } })).toBe(0);
  });

  it("cannot start Flashcoin while its verification gate is closed", async () => {
    const res = await initiate(buyer, orderC, { provider: "FLASH", idempotencyKey: key("flash") }).expect(409);
    expect(res.body.error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(res.body.error.message).toMatch(/Flashcoin/i);
    expect(await prisma.paymentAttempt.count({ where: { orderId: orderC } })).toBe(0);
  });

  it("stays PENDING while the provider prompt is open", async () => {
    const res = await buyer("post", `/payments/attempts/${attemptA}/refresh`).expect(200);
    expect(res.body.status).toBe("PENDING");
    expect(res.body.verifiedAt).toBeNull();
  });

  it("marks the order paid from the verified provider result and writes the ledger once", async () => {
    statusByReference.set(referenceA, "SUCCESSFUL");
    const res = await buyer("post", `/payments/attempts/${attemptA}/refresh`).expect(200);
    expect(res.body.status).toBe("SUCCEEDED");
    expect(res.body.verifiedAt).not.toBeNull();

    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: orderA } });
    expect(payment).toMatchObject({ status: "PAID", verified: true, method: "MTN_MOMO" });
    expect(payment.verifiedAt).not.toBeNull();

    const entries = await prisma.financialLedgerEntry.findMany({ where: { attemptId: attemptA }, orderBy: { type: "asc" } });
    const byType = new Map(entries.map((e) => [e.type, e.amountMinor]));
    expect(byType.get("COLLECTION")).toBe(5199n);
    expect(byType.get("DELIVERY_FEE")).toBe(599n);
    expect(byType.get("TAX")).toBe(600n);
    // Commission is snapshotted on the shipment; the rest is owed to the seller.
    const shipment = await prisma.shipment.findFirstOrThrow({ where: { orderId: orderA } });
    expect(byType.get("COMMISSION")).toBe(shipment.commissionMinor);
    expect(byType.get("SELLER_PAYABLE")).toBe(5199n - 599n - 600n - shipment.commissionMinor);
    for (const e of entries) expect(e.currency).toBe("USD");

    const event = await prisma.paymentEvent.findFirstOrThrow({ where: { orderId: orderA, status: "PAID" } });
    expect(event).toMatchObject({ source: "PROVIDER", amountMinor: 5199n });
  });

  it("keeps the ledger single-entry when the same success is polled again", async () => {
    const before = await prisma.financialLedgerEntry.count({ where: { attemptId: attemptA } });
    const again = await buyer("post", `/payments/attempts/${attemptA}/refresh`).expect(200);
    expect(again.body.status).toBe("SUCCEEDED");
    expect(await prisma.financialLedgerEntry.count({ where: { attemptId: attemptA } })).toBe(before);
  });

  it("records a duplicate callback once and re-checks the provider instead of trusting the body", async () => {
    const payload = { referenceId: referenceA, externalId: attemptA, status: "SUCCESSFUL" };
    const eventId = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const first = await request(app).post("/api/v1/payments/webhooks/mtn").send(payload).expect(200);
    expect(first.body).toMatchObject({ received: true, duplicate: false });
    const second = await request(app).post("/api/v1/payments/webhooks/mtn").send(payload).expect(200);
    expect(second.body).toMatchObject({ received: true, duplicate: true });
    // Exactly one row for that exact body, so a provider retry cannot be processed twice.
    expect(await prisma.paymentWebhookEvent.count({ where: { provider: "MTN_MOMO", eventId } })).toBe(1);

    // The body is unsigned, so its text alone must never write money: the provider now says FAILED.
    statusByReference.set(referenceA, "FAILED");
    const forged = { referenceId: referenceA, externalId: attemptA, status: "SUCCESSFUL", nonce: "forged" };
    await request(app).post("/api/v1/payments/webhooks/mtn").send(forged).expect(200);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: orderA } });
    expect(payment.status).toBe("PAID");
    // A late failure cannot undo a verified success either.
    const attempt = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptA } });
    expect(attempt.status).toBe("SUCCEEDED");
    statusByReference.set(referenceA, "SUCCESSFUL");
  });

  it("settles a still-pending order from a callback that is re-verified", async () => {
    const started = await initiate(buyer, orderB, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("b") }).expect(201);
    attemptB = started.body.id;
    referenceB = started.body.providerReference;
    statusByReference.set(referenceB, "SUCCESSFUL");

    const res = await request(app)
      .post("/api/v1/payments/webhooks/mtn")
      .send({ referenceId: referenceB, externalId: attemptB, status: "SUCCESSFUL" })
      .expect(200);
    expect(res.body).toMatchObject({ received: true, duplicate: false });
    const webhook = await prisma.paymentWebhookEvent.findFirstOrThrow({
      where: { provider: "MTN_MOMO", outcome: "SUCCEEDED", receivedAt: { gte: new Date(stamp) } },
      orderBy: { receivedAt: "desc" },
    });
    expect(webhook.processedAt).not.toBeNull();

    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: orderB } });
    expect(payment).toMatchObject({ status: "PAID", verified: true });
    expect(await prisma.financialLedgerEntry.count({ where: { attemptId: attemptB } })).toBeGreaterThan(0);
  });
});

describe("late results and manual states", () => {
  it("expires a prompt that ran out of time and sends a late success to review, never to paid", async () => {
    orderD = await placeOrder(buyer, "mtn");
    const started = await initiate(buyer, orderD, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("d") }).expect(201);
    attemptD = started.body.id;
    referenceD = started.body.providerReference;

    await prisma.paymentAttempt.update({ where: { id: attemptD }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    const expired = await buyer("post", `/payments/attempts/${attemptD}/refresh`).expect(200);
    expect(expired.body.status).toBe("EXPIRED");

    // Money appears after the local terminal state: an admin re-check flags it for review.
    statusByReference.set(referenceD, "SUCCESSFUL");
    const reviewed = await admin("post", `/admin/payments/attempts/${attemptD}/reconcile`).expect(200);
    expect(reviewed.body.status).toBe("UNDER_REVIEW");
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: orderD } });
    expect(payment.status).toBe("PENDING");
    expect(payment.verified).toBe(false);
    const events = await prisma.paymentAttemptEvent.findMany({ where: { attemptId: attemptD }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.status)).toContain("UNDER_REVIEW");
    expect(events.at(-1)?.source).toBe("ADMIN");
  });

  it("lets a customer cancel only before a prompt is in flight", async () => {
    // A freshly created attempt (no provider prompt yet) can be cancelled by its owner.
    const created = await prisma.paymentAttempt.create({
      data: {
        orderId: orderC,
        userId: (await prisma.user.findUniqueOrThrow({ where: { email: emails.buyer } })).id,
        provider: "MTN_MOMO",
        amountMinor: 5199n,
        phone: "233240000000",
        internalReference: `PAY-TEST-${stamp}`,
        idempotencyKey: key("created"),
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const cancelled = await buyer("post", `/payments/attempts/${created.id}/cancel`).expect(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    // Cancelling twice is harmless and never re-opens it.
    const again = await buyer("post", `/payments/attempts/${created.id}/cancel`).expect(200);
    expect(again.body.status).toBe("CANCELLED");
  });

  it("refuses to cancel a prompt that is already with the provider", async () => {
    const orderE = await placeOrder(buyer, "mtn");
    const started = await initiate(buyer, orderE, { provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("e") }).expect(201);
    expect(started.body.status).toBe("PENDING");
    const refused = await buyer("post", `/payments/attempts/${started.body.id}/cancel`).expect(409);
    expect(refused.body.error.code).toBe("PAYMENT_IN_FLIGHT");
    expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: started.body.id } })).status).toBe("PENDING");
  });
});

describe("access control", () => {
  it("does not let another customer see, poll, cancel or pay for someone else's order", async () => {
    const seen = await other("get", `/payments/attempts/${attemptA}`).expect(404);
    expect(seen.body.error.code).toBe("ATTEMPT_NOT_FOUND");
    await other("post", `/payments/attempts/${attemptA}/refresh`).expect(404);
    await other("post", `/payments/attempts/${attemptA}/cancel`).expect(404);
    const pays = await other("post", `/orders/${orderD}/payments`).send({ provider: "MTN_MOMO", phone: "0240000000", idempotencyKey: key("other") }).expect(404);
    expect(pays.body.error.code).toBe("ORDER_NOT_FOUND");
  });

  it("keeps the admin payment tools away from customers", async () => {
    await buyer("get", "/admin/payments/attempts").expect(403);
    await buyer("get", "/admin/payments/providers").expect(403);
    await buyer("get", "/admin/payments/flashcoin").expect(403);
    await buyer("post", `/admin/payments/attempts/${attemptA}/reconcile`).expect(403);
  });
});

describe("admin payment visibility", () => {
  it("reports exact provider availability and a truthful Flashcoin go/no-go report", async () => {
    const providers = await admin("get", "/admin/payments/providers").expect(200);
    expect(providers.body.live).toBe(true);
    expect(providers.body.providers.map((p: { provider: string }) => p.provider)).toEqual(["MTN_MOMO", "TELECEL_CASH", "FLASH", "STRIPE", "PAYPAL", "PAYSTACK", "USDT_TRC20", "ZAZAPAY"]);
    const mtn = providers.body.providers.find((p: { provider: string }) => p.provider === "MTN_MOMO");
    expect(mtn).toMatchObject({ configured: true, available: true });
    expect(mtn.detail).toMatch(/sandbox/);
    const flash = providers.body.providers.find((p: { provider: string }) => p.provider === "FLASH");
    expect(flash.available).toBe(false);

    const report = await admin("get", "/admin/payments/flashcoin").expect(200);
    expect(report.body).toMatchObject({ enabled: false, asset: expect.any(String), network: expect.any(String), checkedAt: expect.any(String) });
    expect(report.body.requirements.length).toBeGreaterThan(0);
    for (const req of report.body.requirements) {
      expect(["PASS", "FAIL", "BLOCKED"]).toContain(req.status);
      expect(req.evidence.length).toBeGreaterThan(0);
    }
    expect(report.body.requirements.some((r: { status: string }) => r.status === "BLOCKED")).toBe(true);
    expect(report.body.summary).toMatch(/disabled|not|blocked/i);
    expect(report.body.setup.p2pPort).toBe(7107);
    process.env["FLASH_RPC_PASSWORD"] = "hunter2-test-secret-value";
    process.env["FLASH_RPC_USER"] = "rpc-user-test-value";
    try {
      const again = await admin("get", "/admin/payments/flashcoin").expect(200);
      expect(JSON.stringify(again.body)).not.toContain("hunter2-test-secret-value"); // the report names missing settings, never values
      expect(JSON.stringify(again.body)).not.toContain("rpc-user-test-value");
    } finally {
      delete process.env["FLASH_RPC_PASSWORD"];
      delete process.env["FLASH_RPC_USER"];
    }
  });

  it("runs a fresh Flashcoin check on request, takes no input, and cannot be talked into a pass", async () => {
    // no node is configured in tests, so the honest answer is "not reached" and every node check stays blocked
    const res = await admin("post", "/admin/payments/flashcoin/health-check").send({ verdicts: { network: { status: "PASS" } }, enabled: true }).expect(200);
    expect(res.body.enabled).toBe(false);
    expect(res.body.node).toMatchObject({ nodeReached: false });
    for (const id of ["network", "node", "address"]) expect(res.body.requirements.find((r: { id: string }) => r.id === id).status).toBe("BLOCKED");
    expect(res.body.failedChecks).toContain("network");
    await buyer("post", "/admin/payments/flashcoin/health-check").expect(403);
  });

  it("keeps MTN MoMo available while Flashcoin has no node (a Flashcoin outage cannot take other methods down)", async () => {
    const providers = await admin("get", "/admin/payments/providers").expect(200);
    expect(providers.body.providers.find((p: { provider: string }) => p.provider === "MTN_MOMO").available).toBe(true);
    expect(providers.body.providers.find((p: { provider: string }) => p.provider === "FLASH").available).toBe(false);
  });

  it("shows the attempt feed with masked numbers and lets finance staff open the event history", async () => {
    const feed = await admin("get", `/admin/payments/attempts?provider=MTN_MOMO&q=${encodeURIComponent(orderA)}`).expect(200);
    expect(feed.body.total).toBe(1);
    const row = feed.body.items[0];
    expect(row).toMatchObject({ id: attemptA, orderId: orderA, customer: emails.buyer, provider: "MTN_MOMO", status: "SUCCEEDED", amount: "51.99" });
    expect(row.phoneMasked).toBe("024 ••• 00");
    expect(JSON.stringify(feed.body)).not.toContain("233240000000");

    const detail = await admin("get", `/admin/payments/attempts/${attemptA}`).expect(200);
    expect(detail.body.attempt.id).toBe(attemptA);
    expect(detail.body.events.length).toBeGreaterThanOrEqual(2);
    expect(detail.body.order).toMatchObject({ id: orderA, total: "51.99", paymentStatus: "PAID", paymentMethod: "MTN_MOMO" });

    const filtered = await admin("get", `/admin/payments?method=MTN_MOMO&verification=verified&q=${encodeURIComponent(emails.buyer)}`).expect(200);
    expect(filtered.body.total).toBeGreaterThanOrEqual(2);
    for (const p of filtered.body.items) {
      expect(p.verified).toBe(true);
      expect(p.method).toBe("MTN_MOMO");
    }
  });

  it("rejects an unknown attempt filter instead of ignoring it", async () => {
    await admin("get", "/admin/payments/attempts?status=NOPE").expect(400);
  });
});

describe("Telecel callbacks", () => {
  beforeAll(() => {
    process.env["TELECEL_API_BASE_URL"] = fakeBase;
    process.env["TELECEL_API_KEY"] = "telecel-key";
    process.env["TELECEL_API_SECRET"] = "telecel-secret";
    process.env["TELECEL_WEBHOOK_SECRET"] = "telecel-webhook-secret";
  });

  it("rejects a callback with no valid signature and records the attempt", async () => {
    const body = JSON.stringify({ reference: "unknown-ref", id: "tel-1", status: "SUCCESSFUL" });
    const res = await request(app).post("/api/v1/payments/webhooks/telecel").set("content-type", "application/json").send(body).expect(401);
    expect(res.body.received).toBe(false);
    const recorded = await prisma.paymentWebhookEvent.findFirstOrThrow({ where: { provider: "TELECEL_CASH", signatureValid: false, receivedAt: { gte: new Date(stamp) } } });
    expect(recorded.outcome).toBe("BAD_SIGNATURE");
  });

  it("accepts a correctly signed callback but does nothing when no attempt matches", async () => {
    const body = JSON.stringify({ reference: "unknown-ref-2", id: "tel-2", status: "SUCCESSFUL" });
    const signature = createHmac("sha256", "telecel-webhook-secret").update(body).digest("hex");
    const res = await request(app)
      .post("/api/v1/payments/webhooks/telecel")
      .set("content-type", "application/json")
      .set("x-signature", signature)
      .send(body)
      .expect(200);
    expect(res.body).toMatchObject({ received: true, duplicate: false });
    const recorded = await prisma.paymentWebhookEvent.findFirstOrThrow({ where: { provider: "TELECEL_CASH", signatureValid: true, receivedAt: { gte: new Date(stamp) } } });
    expect(recorded.outcome).toBe("NO_ATTEMPT");
  });

  afterAll(() => {
    for (const name of ["TELECEL_API_BASE_URL", "TELECEL_API_KEY", "TELECEL_API_SECRET", "TELECEL_WEBHOOK_SECRET"]) delete process.env[name];
  });
});
