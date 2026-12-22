import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { recoverMissedPayments, reconcilePending } from "../src/modules/payments/service.js";
import { startFakeZazapay, type FakeZazapay } from "../../../scripts/fake-zazapay.mjs";
import { signUp } from "./signUp.js";

/**
 * Crypto through ZazaPay, end to end against a local stand-in that follows ZazaPay's integration guide. The real client,
 * webhook check, state machine and ledger run.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = { admin: `zaza-admin-${stamp}@lazaada.test`, seller: `zaza-seller-${stamp}@lazaada.test`, buyer: `zaza-buyer-${stamp}@lazaada.test` };
const ENV: Record<string, string> = { PAYMENTS_LIVE: "true", ZAZAPAY_API_KEY: "sk_live_test_zazapay", ZAZAPAY_WEBHOOK_SECRET: "zaza-test-secret" };

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let sellerId = "";
let bigId = "";
let smallId = "";
let zaza: FakeZazapay;
let shop: Server;

beforeAll(async () => {
  shop = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
  zaza = await startFakeZazapay(0, { shopUrl: `http://localhost:${(shop.address() as AddressInfo).port}` });
  Object.assign(process.env, ENV, { ZAZAPAY_API_BASE_URL: zaza.url });
  for (const name of ["STRIPE_SECRET_KEY", "PAYPAL_CLIENT_ID", "PAYSTACK_SECRET_KEY"]) delete process.env[name];
  process.env["FLASHCOIN_PAYMENTS_ENABLED"] = "false";
  process.env["ALLOW_GHS_WALLETS"] = "false";
  [admin, seller, buyer] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "Zaza Owner", phone: "(555) 234-5678", description: "Goods", name: `Zaza shop ${stamp}`, city: "Austin" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  const make = async (title: string, price: string): Promise<string> => (await seller("post", "/seller/products").send({ title: `${title} ${stamp}`, categoryId, price, stock: 200 }).expect(201)).body.id as string;
  bigId = await make("Zaza lamp", "100.25");
  smallId = await make("Zaza sticker", "5.00");
});

afterAll(async () => {
  const ids = (await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } })).map((u) => u.id);
  const orders = (await prisma.order.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((o) => o.id);
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await zaza.close();
  await new Promise<void>((r) => shop.close(() => r()));
  for (const name of [...Object.keys(ENV), "ZAZAPAY_API_BASE_URL"]) delete process.env[name];
  await prisma.$disconnect();
  redis.disconnect();
});

let clicks = 0;
const key = (): string => `zaza-${stamp}-${(clicks += 1)}`;
async function order(productId = bigId, paymentMethod = "zazapay"): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  return (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod }).expect(201)).body.id as string;
}
const pay = (orderId: string, coin = "USDT_TRON") => buyer("post", `/orders/${orderId}/payments`).send({ provider: "ZAZAPAY", coin, idempotencyKey: key() });
async function started(coin?: string) {
  const orderId = await order();
  const a = (await pay(orderId, coin).expect(201)).body;
  return { orderId, a, price: Number(a.amount) };
}
const refresh = async (id: string) => (await buyer("post", `/payments/attempts/${id}/refresh`).expect(200)).body;
const told = (ref: string, event: string, options?: Parameters<FakeZazapay["webhook"]>[2]) => zaza.webhook(event, zaza.lookupView(zaza.find(ref)!), options);
const attempt = (id: string) => prisma.paymentAttempt.findUniqueOrThrow({ where: { id }, include: { events: { orderBy: { createdAt: "asc" } } } });
const payment = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { orderId } });
const collections = (orderId: string) => prisma.financialLedgerEntry.count({ where: { orderId, type: "COLLECTION" } });
const methods = async () => (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods as { id: string; minAmountMinor?: number }[];
async function without(name: string, run: () => Promise<void>, value?: string): Promise<void> {
  const kept = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try { await run(); } finally { process.env[name] = kept; }
}

describe("when ZazaPay is offered", () => {
  it("is listed with its 50 dollar minimum once both keys are set", async () => {
    expect((await methods()).find((m) => m.id === "zazapay")).toMatchObject({ provider: "ZAZAPAY", available: true, minAmountMinor: 5000 });
  });

  it.each([["ZAZAPAY_API_KEY", undefined], ["ZAZAPAY_WEBHOOK_SECRET", undefined], ["ZAZAPAY_API_KEY", "not-a-key"]])("is not listed, and takes no order, when %s is %s", async (name, value) => {
    await without(name, async () => {
      expect((await methods()).some((m) => m.id === "zazapay")).toBe(false);
      await buyer("post", "/cart/items").send({ productId: bigId, qty: 1 }).expect(201);
      expect((await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "zazapay" }).expect(400)).body.error.code).toBe("PAYMENT_METHOD_UNAVAILABLE");
      await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
    }, value);
  });

  it("refuses an order under 50 dollars, at checkout and when paying an existing order", async () => {
    await buyer("post", "/cart/items").send({ productId: smallId, qty: 1 }).expect(201);
    const refused = await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "zazapay" }).expect(400);
    expect(refused.body.error.message).toContain("$50");
    await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
    const cod = await order(smallId, "cod");
    expect((await pay(cod).expect(409)).body.error.message).toContain("$50");
  });

  it("never shows the key to an admin", async () => {
    const body = (await admin("get", "/admin/payments/providers").expect(200)).body as { providers: { provider: string; available: boolean }[] };
    expect(body.providers.find((p) => p.provider === "ZAZAPAY")?.available).toBe(true);
    expect(JSON.stringify(body)).not.toContain("sk_live");
  });
});

describe("starting a payment", () => {
  it("asks ZazaPay for US dollars and shows the address, coin and network", async () => {
    const { a, orderId } = await started("USDC_BASE");
    const sent = zaza.state.created.at(-1)!;
    expect(sent).toMatchObject({ asset: "USDC", chain: "BASE", amount: Number(a.amount), amount_currency: "USD", reference: a.internalReference });
    expect(zaza.state.keys.at(-1)).toBe(a.internalReference);
    expect(JSON.stringify(sent)).not.toContain(emails.buyer);
    expect(a).toMatchObject({ status: "PENDING", redirectUrl: null });
    expect(a.zazapay).toMatchObject({ coin: "USDC_BASE", asset: "USDC", address: zaza.find(a.internalReference)!.address, amount: a.amount, received: "0.00", remaining: a.amount });
    expect(a.zazapay.network).toContain("Base");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("needs a coin we offer", async () => {
    const orderId = await order();
    await pay(orderId, "USDC_TRON").expect(400);
    await buyer("post", `/orders/${orderId}/payments`).send({ provider: "ZAZAPAY", idempotencyKey: key() }).expect(400);
  });

  it("repeats a lost request with the same key, so only one payment is made", async () => {
    const before = zaza.state.payments.size;
    zaza.state.failCreate = [502];
    const { a } = await started();
    expect(a.status).toBe("PENDING");
    expect(zaza.state.keys.slice(-2)).toEqual([a.internalReference, a.internalReference]);
    expect(zaza.state.payments.size).toBe(before + 1);
  });

  it("keeps ZazaPay's own words from the customer and lets them try again", async () => {
    const orderId = await order();
    zaza.state.failCreate = [403];
    const refused = await pay(orderId).expect(502);
    expect(refused.body.error.message).not.toContain("ip address");
    expect((await prisma.paymentAttempt.findFirstOrThrow({ where: { orderId } })).status).toBe("FAILED");
    await pay(orderId).expect(201);
  });

  it("gives the same address back for the same coin, and closes the old one for another coin", async () => {
    const { orderId, a } = await started();
    expect((await pay(orderId).expect(201)).body.id).toBe(a.id);
    const other = (await pay(orderId, "USDT_BSC").expect(201)).body;
    expect(other.id).not.toBe(a.id);
    const closed = (await buyer("get", `/payments/attempts/${a.id}`).expect(200)).body;
    expect(closed.status).toBe("CANCELLED");
    expect(closed.zazapay.address).toBeNull(); // nobody should send to it now
  });
});

describe("callbacks", () => {
  it("marks the order paid once, however often it is told", async () => {
    const { orderId, a, price } = await started();
    zaza.receive(a.internalReference, price);
    expect(await told(a.internalReference, "tenant.payment.confirmed")).toBe(200);
    expect(await told(a.internalReference, "tenant.payment.confirmed")).toBe(200);
    expect(await payment(orderId)).toMatchObject({ status: "PAID", verified: true, method: "ZAZAPAY", provider: "ZAZAPAY" });
    expect(await collections(orderId)).toBe(1);
  });

  it("refuses a wrong signature and an old message, and stores neither", async () => {
    const { orderId, a, price } = await started();
    zaza.receive(a.internalReference, price);
    const before = await prisma.paymentWebhookEvent.count({ where: { provider: "ZAZAPAY" } });
    expect(await told(a.internalReference, "tenant.payment.confirmed", { signature: "00".repeat(32) })).toBe(401);
    expect(await told(a.internalReference, "tenant.payment.confirmed", { timestamp: Math.floor(Date.now() / 1000) - 400 })).toBe(401);
    expect(await prisma.paymentWebhookEvent.count({ where: { provider: "ZAZAPAY" } })).toBe(before);
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("believes ZazaPay's own answer, not the message", async () => {
    const { orderId, a } = await started();
    expect(await zaza.webhook("tenant.payment.confirmed", { ...zaza.lookupView(zaza.find(a.internalReference)!), status: "confirmed" })).toBe(200);
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("asks to be called again when it could not check, then settles", async () => {
    const { orderId, a, price } = await started();
    zaza.receive(a.internalReference, price);
    zaza.state.failLookup = 1;
    expect(await told(a.internalReference, "tenant.payment.confirmed")).toBe(500);
    expect(await told(a.internalReference, "tenant.payment.confirmed")).toBe(200);
    expect((await payment(orderId)).status).toBe("PAID");
  });

  it("notes extra money and the payout in the payment's history without paying the order twice", async () => {
    const { orderId, a, price } = await started();
    const p = zaza.receive(a.internalReference, price);
    await told(a.internalReference, "tenant.payment.confirmed");
    zaza.receive(a.internalReference, 10);
    expect(await told(a.internalReference, "tenant.payment.overpaid")).toBe(200);
    const payout = { id: `po-${stamp}`, payment_id: p.id, payment_reference: p.reference, status: "completed", net: "95.000000", fee: "1.000000", transfer_fee: "4.000000", tx_hash: "9f2c", address: "TOwner" };
    expect(await zaza.webhook("tenant.payout.completed", payout)).toBe(200);
    expect(await collections(orderId)).toBe(1);
    const history = JSON.stringify((await attempt(a.id)).events.map((e) => e.detail));
    expect(history).toContain("overpaid");
    expect(history).toContain("95.000000");
    const invoice = (await admin("get", `/admin/invoices/${orderId}`).expect(200)).body;
    expect(JSON.stringify(invoice)).toContain(p.id);
  });
});

describe("the wrong amount, or the wrong moment", () => {
  it("shows what is still owed after a part payment, keeps the address open, and settles with the rest", async () => {
    const { orderId, a, price } = await started();
    zaza.receive(a.internalReference, 40);
    await told(a.internalReference, "tenant.payment.underpaid");
    await prisma.paymentAttempt.update({ where: { id: a.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const part = await refresh(a.id);
    expect(part.status).toBe("PENDING"); // their money is in it, so time running out changes nothing
    expect(part.zazapay).toMatchObject({ received: "40.00", remaining: (price - 40).toFixed(2) });
    expect((await buyer("post", `/payments/attempts/${a.id}/cancel`).expect(409)).body.error.message).toContain("rest");
    await pay(orderId, "USDT_BSC").expect(409);
    zaza.receive(a.internalReference, price - 40);
    expect((await refresh(a.id)).status).toBe("SUCCEEDED");
    expect((await payment(orderId)).status).toBe("PAID");
  });

  it("accepts the half cent ZazaPay forgives", async () => {
    const { a, price } = await started();
    zaza.receive(a.internalReference, price - 0.005);
    expect((await refresh(a.id)).status).toBe("SUCCEEDED");
  });

  it.each([
    ["a different price", (p: { price: number }) => { p.price -= 10; }],
    ["another currency", (p: { currency: string }) => { p.currency = "GHS"; }],
    ["less than the price, although confirmed", (p: { received: number }) => { p.received -= 5; }],
  ])("sends %s to a person", async (_name, spoil) => {
    const { orderId, a, price } = await started();
    spoil(zaza.receive(a.internalReference, price));
    expect((await refresh(a.id)).status).toBe("UNDER_REVIEW");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it.each([["all of it", 1], ["part of it", 0.4]])("sends money that arrives after cancelling (%s) to a person", async (_name, share) => {
    const { orderId, a, price } = await started();
    expect((await buyer("post", `/payments/attempts/${a.id}/cancel`).expect(200)).body.status).toBe("CANCELLED");
    zaza.receive(a.internalReference, price * share);
    await told(a.internalReference, share === 1 ? "tenant.payment.confirmed" : "tenant.payment.underpaid");
    expect((await attempt(a.id)).status).toBe("UNDER_REVIEW");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("does not cancel a payment it cannot check", async () => {
    const { a } = await started();
    zaza.state.failLookup = 1;
    await buyer("post", `/payments/attempts/${a.id}/cancel`).expect(503);
    expect((await attempt(a.id)).status).toBe("PENDING");
  });

  it("closes an unpaid payment when its day is over", async () => {
    const { a } = await started();
    const days = (new Date(a.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(days).toBeGreaterThan(23);
    await prisma.paymentAttempt.update({ where: { id: a.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await reconcilePending();
    expect((await attempt(a.id)).status).toBe("EXPIRED");
  });

  it.each(["failed", "expired"] as const)("closes a payment ZazaPay ended as %s, shows no address, and lets them start again", async (status) => {
    const { orderId, a } = await started();
    zaza.find(a.internalReference)!.status = status;
    expect(await told(a.internalReference, `tenant.payment.${status}`)).toBe(200);
    const seen = await refresh(a.id);
    expect(seen.status).toBe("FAILED");
    expect(seen.zazapay.address).toBeNull();
    expect((await payment(orderId)).status).toBe("PENDING");
    await pay(orderId, "USDT_BSC").expect(201);
  });

  it("sends a payment ZazaPay ended with part of the money in it to a person, also when no callback came", async () => {
    const { orderId, a } = await started();
    Object.assign(zaza.receive(a.internalReference, 30), { status: "expired" });
    await prisma.paymentAttempt.update({ where: { id: a.id }, data: { status: "CANCELLED" } });
    await recoverMissedPayments("ZAZAPAY");
    expect((await attempt(a.id)).status).toBe("UNDER_REVIEW");
    const open = await started();
    Object.assign(zaza.receive(open.a.internalReference, 30), { status: "failed" });
    expect((await refresh(open.a.id)).status).toBe("UNDER_REVIEW");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("a paid order stays paid if ZazaPay later says expired", async () => {
    const { orderId, a, price } = await started();
    zaza.receive(a.internalReference, price);
    await told(a.internalReference, "tenant.payment.confirmed");
    zaza.find(a.internalReference)!.status = "expired";
    await told(a.internalReference, "tenant.payment.expired");
    expect((await payment(orderId)).status).toBe("PAID");
  });

  it("says to wait when ZazaPay asks us to slow down, and changes nothing", async () => {
    const { a } = await started();
    zaza.state.busy = 1;
    expect((await buyer("post", `/payments/attempts/${a.id}/refresh`)).body.error.message).toContain("busy");
    expect((await attempt(a.id)).status).toBe("PENDING");
  });

  it("finds a payment no callback told us about", async () => {
    const { orderId, a, price } = await started();
    zaza.receive(a.internalReference, price);
    const found = await recoverMissedPayments("ZAZAPAY");
    expect(found.recovered).toBeGreaterThanOrEqual(1);
    expect((await payment(orderId)).status).toBe("PAID");
  });
});

describe("the ZazaPay account, for staff", () => {
  const account = async () => (await admin("get", "/admin/payments/zazapay").expect(200)).body;
  const payout = { reference: "tpo_1", payment_reference: "PAY-1", status: "held", gross: "100.000000", fee: "1.000000", transfer_fee: "4.000000", net: "95.000000", tx_hash: null, address: "TOwnerSecretAddress", created_at: "2026-12-21T10:09:15Z" };

  it("shows balances and payouts, without the payout address or the key", async () => {
    zaza.state.payouts = [payout, { ...payout, reference: "tpo_2", status: "completed", tx_hash: "ab".repeat(32) }];
    const seen = await account();
    expect(seen).toMatchObject({ configured: true, problems: [], balances: [{ asset: "USDT", available: "12.50", reserved: "0.00" }] });
    expect(seen.payouts).toMatchObject([{ reference: "tpo_1", status: "held", net: "95.00", fees: "5.00", txHash: null }, { reference: "tpo_2", txHash: "ab".repeat(32) }]);
    expect(JSON.stringify(seen)).not.toMatch(/TOwnerSecretAddress|sk_live/);
  });

  it("still shows payouts when the key may not read balances, and says what is missing", async () => {
    zaza.state.noWalletScope = true;
    try {
      const seen = await account();
      expect(seen.balances).toBeNull();
      expect(seen.payouts).toHaveLength(2);
      expect(seen.problems[0]).toContain("wallets:read");
    } finally { zaza.state.noWalletScope = false; }
  });

  it("tells a firewall block from a refused key, and logs what ZazaPay support needs to lift it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      zaza.state.blocked = 2;
      const seen = await account();
      expect(seen.balances).toBeNull();
      expect(seen.problems).toHaveLength(1); // one cause, said once
      expect(seen.problems[0]).toContain("9abc123def456789-IAD");
      expect(seen.problems[0]).not.toContain("wallets:read");
      const line = warn.mock.calls.map((c) => String(c[0])).find((l) => l.includes("zazapay_refused"));
      expect(JSON.parse(line!)).toMatchObject({ status: 403, message: null, blocked: true, ray: "9abc123def456789-IAD", mitigated: "challenge" });
    } finally { zaza.state.blocked = 0; warn.mockRestore(); }
  });

  it("is only for staff who may see payments, and is empty without keys", async () => {
    await buyer("get", "/admin/payments/zazapay").expect(403);
    await without("ZAZAPAY_API_KEY", async () => { expect(await account()).toEqual({ configured: false, balances: null, payouts: null, problems: [] }); });
  });
});
