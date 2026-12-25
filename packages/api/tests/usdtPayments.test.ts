import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { startFakeTronscan, markPaid, type FakeTronscan } from "../../../scripts/fake-tronscan.mjs";
import { signUp } from "./signUp.js";

/**
 * USDT (TRC-20) checkout end to end against a local fake of the Tronscan API: place an order on USDT, submit the
 * on-chain transaction hash, and the order is marked paid only when the right amount reaches our address with
 * enough confirmations. The real provider client, verifier, state machine and ledger run.
 */
const app = createApp();
const stamp = Date.now();
const OUR = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `usdt-admin-${stamp}@lazaada.test`,
  seller: `usdt-seller-${stamp}@lazaada.test`,
  buyer: `usdt-buyer-${stamp}@lazaada.test`,
};
const ENV: Record<string, string> = {
  PAYMENTS_LIVE: "true",
  USDT_PAYMENTS_ENABLED: "true",
  TRON_RECEIVING_ADDRESS: OUR,
  TRON_RISK_REVIEW: "completed",
  TRON_REQUIRED_CONFIRMATIONS: "19",
};

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let seller: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let sellerId = "";
let productId = "";
let tron: FakeTronscan;

beforeAll(async () => {
  tron = await startFakeTronscan(0);
  Object.assign(process.env, ENV, { TRON_API_BASE_URL: tron.url });
  for (const name of ["STRIPE_SECRET_KEY", "PAYPAL_CLIENT_ID", "PAYSTACK_SECRET_KEY"]) delete process.env[name];
  process.env["FLASHCOIN_PAYMENTS_ENABLED"] = "false";
  process.env["ALLOW_GHS_WALLETS"] = "false";

  [admin, seller, buyer] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "USDT Owner", phone: "(555) 234-5678", description: "Goods", name: `USDT shop ${stamp}`, city: "Austin" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `USDT item ${stamp}`, categoryId, price: "20.00", stock: 200 }).expect(201)).body.id;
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
  await tron.close();
  for (const name of [...Object.keys(ENV), "TRON_API_BASE_URL"]) delete process.env[name];
  await prisma.$disconnect();
  redis.disconnect();
});

let clicks = 0;
const key = (): string => `usdt-${stamp}-${(clicks += 1)}`;
const hashOf = (seed: string): string => seed.repeat(64).slice(0, 64);
const addToCart = () => buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
async function placeOrder(): Promise<string> {
  await buyer("delete", "/cart").expect(200); // an unpaid order leaves its items in the cart
  await addToCart();
  return (await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "usdt" }).expect(201)).body.id as string;
}
async function startPay(orderId: string) {
  return (await buyer("post", `/orders/${orderId}/payments`).send({ provider: "USDT_TRC20", idempotencyKey: key() }).expect(201)).body;
}
const submit = (id: string, txid: string) => buyer("post", `/payments/attempts/${id}/txid`).send({ txid });
const payment = (orderId: string) => prisma.payment.findUniqueOrThrow({ where: { orderId } });
const ledger = (orderId: string) => prisma.financialLedgerEntry.findMany({ where: { orderId } });

describe("USDT (TRC-20) checkout", () => {
  it("offers USDT once the receiver is configured and reviewed", async () => {
    const body = (await request(app).get("/api/v1/payments/methods").expect(200)).body as { methods: { id: string; provider: string | null; available: boolean }[] };
    const usdt = body.methods.find((m) => m.id === "usdt");
    expect(usdt).toBeTruthy();
    expect(usdt?.available).toBe(true);
    expect(usdt?.provider).toBe("USDT_TRC20");
  });

  it("starts a pending attempt with the address and amount to send", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    expect(a.status).toBe("PENDING");
    expect(a.provider).toBe("USDT_TRC20");
    expect(a.usdt).toBeTruthy();
    expect(a.usdt.address).toBe(OUR);
    // the price plus a fraction of a cent that belongs to this order alone
    const extra = BigInt(a.usdt.amountUnits) - BigInt(Math.round(Number(a.amount) * 100)) * 10_000n;
    expect(extra > 0n && extra < 10_000n).toBe(true);
    expect(Number(a.usdt.amountUsdt)).toBe(Number(a.usdt.amountUnits) / 1_000_000);
    expect(a.usdt.txid).toBeNull();
  });

  it("marks the order paid when a matching, confirmed transfer is submitted", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const hash = hashOf("1");
    markPaid(tron.state, hash, OUR, a.usdt.amountUnits);
    const res = (await submit(a.id, hash).expect(200)).body;
    expect(res.status).toBe("SUCCEEDED");
    expect(res.usdt.txid).toBe(hash);
    const paid = await payment(orderId);
    expect(paid.status).toBe("PAID");
    expect(paid.verified).toBe(true);
    expect(paid.method).toBe("USDT_TRC20");
    expect(await ledger(orderId)).not.toHaveLength(0);
  });

  it("holds an underpayment for review instead of marking it paid", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const hash = hashOf("2");
    markPaid(tron.state, hash, OUR, (BigInt(a.usdt.amountUnits) - 10_000n).toString()); // one cent short
    const res = (await submit(a.id, hash).expect(200)).body;
    expect(res.status).toBe("UNDER_REVIEW");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("stays pending below the required confirmations", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const hash = hashOf("3");
    markPaid(tron.state, hash, OUR, a.usdt.amountUnits, { confirmed: false, confirmations: 3 });
    const res = (await submit(a.id, hash).expect(200)).body;
    expect(res.status).toBe("PENDING");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("stays pending when the hash is not on-chain yet", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const res = (await submit(a.id, hashOf("4")).expect(200)).body;
    expect(res.status).toBe("PENDING");
  });

  it("rejects a transfer to a different address", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const hash = hashOf("5");
    markPaid(tron.state, hash, "TAnotherAddressXXXXXXXXXXXXXXXXXXXXX", a.usdt.amountUnits);
    const res = (await submit(a.id, hash).expect(200)).body;
    expect(res.status).toBe("FAILED");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("never lets one transfer pay for two orders", async () => {
    const first = await startPay(await placeOrder());
    const hash = hashOf("6");
    markPaid(tron.state, hash, OUR, first.usdt.amountUnits);
    expect((await submit(first.id, hash).expect(200)).body.status).toBe("SUCCEEDED");
    const orderId = await placeOrder();
    const second = await startPay(orderId);
    // A paid order's amount goes back into the pool, so another order can be given it by chance. Make it happen every time:
    // with the same price and amount, only the transaction ID can tell the two apart.
    await prisma.paymentAttempt.update({ where: { id: second.id }, data: { metadata: { usdtUnits: first.usdt.amountUnits } } });
    expect((await submit(second.id, hash).expect(409)).body.error.code).toBe("TXID_USED");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("does not let a buyer claim somebody else's transfer for the same price", async () => {
    const victim = await startPay(await placeOrder());
    const orderId = await placeOrder();
    const thief = await startPay(orderId);
    expect(thief.usdt.amountUnits).not.toBe(victim.usdt.amountUnits); // two unpaid orders never share an amount
    const hash = hashOf("7");
    markPaid(tron.state, hash, OUR, victim.usdt.amountUnits);
    expect((await submit(thief.id, hash).expect(200)).body.status).toBe("UNDER_REVIEW");
    expect((await payment(orderId)).status).toBe("PENDING");
    // the real buyer is not locked out by the attempt that quoted their transfer first
    expect((await submit(victim.id, hash).expect(200)).body.status).toBe("SUCCEEDED");
  });

  it("does not count a transfer made before the order existed", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const hash = hashOf("8");
    markPaid(tron.state, hash, OUR, a.usdt.amountUnits, { timestamp: Date.now() - 60 * 60_000 });
    const res = (await submit(a.id, hash).expect(200)).body;
    expect(res.status).toBe("PENDING");
    expect(res.instructions).toContain("older than the order");
    expect((await payment(orderId)).status).toBe("PENDING");
  });

  it("does not time out an attempt whose transfer is on the chain and still confirming", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    const hash = hashOf("9");
    markPaid(tron.state, hash, OUR, a.usdt.amountUnits, { confirmed: false, confirmations: 2 });
    await prisma.paymentAttempt.update({ where: { id: a.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await submit(a.id, hash).expect(200)).body.status).toBe("PENDING");
    markPaid(tron.state, hash, OUR, a.usdt.amountUnits);
    expect((await buyer("post", `/payments/attempts/${a.id}/refresh`).expect(200)).body.status).toBe("SUCCEEDED");
  });

  it("rejects a malformed transaction id", async () => {
    const orderId = await placeOrder();
    const a = await startPay(orderId);
    await submit(a.id, "not-a-real-hash").expect(400);
  });
});
