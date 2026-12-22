import request from "supertest";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { startFakeTronscan, markPaid, type FakeTronscan } from "../../../scripts/fake-tronscan.mjs";
import { signUp } from "./signUp.js";

/**
 * The cart keeps its items until the order made from it is paid, or the shopper takes them out. Leaving the payment
 * page and coming back must never empty it, make a second order, or let the shopper's own unpaid order look like "sold out".
 */
const app = createApp();
const stamp = Date.now();
const OUR = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = {
  admin: `kept-admin-${stamp}@lazaada.test`,
  seller: `kept-seller-${stamp}@lazaada.test`,
  buyer: `kept-buyer-${stamp}@lazaada.test`,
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
let categoryId = "";
let tron: FakeTronscan;

beforeAll(async () => {
  tron = await startFakeTronscan(0);
  Object.assign(process.env, ENV, { TRON_API_BASE_URL: tron.url });
  for (const name of ["STRIPE_SECRET_KEY", "PAYPAL_CLIENT_ID", "PAYSTACK_SECRET_KEY"]) delete process.env[name];
  process.env["FLASHCOIN_PAYMENTS_ENABLED"] = "false";
  process.env["ALLOW_GHS_WALLETS"] = "false";
  process.env["PAY_ON_DELIVERY"] = "true";

  [admin, seller, buyer] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  for (const who of [admin, seller, buyer]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  categoryId = (await prisma.category.findFirstOrThrow()).id;
  sellerId = (await seller("post", "/seller/apply").send({ contactName: "USDT Owner", phone: "(555) 234-5678", description: "Goods", name: `Kept shop ${stamp}`, city: "Austin" }).expect(201)).body.shop.id;
  await admin("patch", `/admin/sellers/${sellerId}`).send({ status: "APPROVED" }).expect(200);
  productId = (await seller("post", "/seller/products").send({ title: `Kept item ${stamp}`, categoryId, price: "20.00", stock: 200 }).expect(201)).body.id;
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
const key = (): string => `kept-${stamp}-${(clicks += 1)}`;
const add = (id = productId, qty = 1) => buyer("post", "/cart/items").send({ productId: id, qty }).expect(201);
const checkout = (paymentMethod = "usdt", more: object = {}) => buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod, ...more });
const pay = (orderId: string, more: object = {}) => buyer("post", `/orders/${orderId}/payments`).send({ provider: "USDT_TRC20", idempotencyKey: key(), ...more });
type Line = { id: string; productId: string; qty: number; stock: number; availability: string };
const cart = async () => {
  const body = (await buyer("get", "/cart").expect(200)).body as { itemCount: number; blockedCount: number; groups: { items: Line[] }[] };
  return { count: body.itemCount, blocked: body.blockedCount, lines: body.groups.flatMap((g) => g.items) };
};
const stockOf = async (id: string) => (await prisma.productVariant.findFirstOrThrow({ where: { productId: id } })).stock;
const newProduct = async (stock: number) => (await seller("post", "/seller/products").send({ title: `Kept item ${stamp} ${(clicks += 1)}`, categoryId, price: "20.00", stock }).expect(201)).body.id as string;
const payInFull = async (attempt: { id: string; usdt: { amountUnits: string } }) => {
  const hash = randomBytes(32).toString("hex");
  markPaid(tron.state, hash, OUR, attempt.usdt.amountUnits);
  expect((await buyer("post", `/payments/attempts/${attempt.id}/txid`).send({ txid: hash }).expect(200)).body.status).toBe("SUCCEEDED");
};
const giveUp = (orderId: string) => prisma.paymentAttempt.updateMany({ where: { orderId }, data: { status: "EXPIRED" } });
const orders = () => prisma.order.findMany({ where: { user: { email: emails.buyer } }, orderBy: { placedAt: "asc" }, include: { payment: true } });

beforeEach(async () => {
  await buyer("delete", "/cart").expect(200);
});

describe("the cart until the order is paid", () => {
  it("keeps the items when the payment is started and left, and empties when it is paid", async () => {
    await add(productId, 2);
    const order = (await checkout().expect(201)).body;
    expect((await cart()).count).toBe(2);
    const attempt = (await pay(order.id).expect(201)).body;
    expect((await cart()).count).toBe(2);
    await payInFull(attempt);
    expect((await cart()).count).toBe(0);
  });

  it("keeps the items when the payment fails, runs out of time, or the order is cancelled", async () => {
    await add();
    const order = (await checkout().expect(201)).body;
    await pay(order.id).expect(201);
    await giveUp(order.id);
    expect((await cart()).count).toBe(1);
    await buyer("post", `/orders/${order.id}/cancel`).expect(200);
    expect(await cart()).toMatchObject({ count: 1, blocked: 0 });
  });

  it("still empties the cart at once for pay on delivery", async () => {
    await add();
    await checkout("cod").expect(201);
    expect((await cart()).count).toBe(0);
  });

  it("takes out only what was paid for", async () => {
    const other = await newProduct(5);
    await add(productId, 1);
    const order = (await checkout().expect(201)).body;
    const attempt = (await pay(order.id).expect(201)).body;
    await add(productId, 2);
    await add(other, 1);
    await payInFull(attempt);
    const after = await cart();
    expect(after.lines.map((l) => [l.productId, l.qty]).sort()).toEqual([[productId, 2], [other, 1]].sort());
  });

  it("empties when staff record the payment by hand", async () => {
    await add();
    const order = (await checkout().expect(201)).body;
    await admin("patch", `/admin/orders/${order.id}/payment`).send({ status: "PAID", reference: `hand-${stamp}` }).expect(200);
    expect((await cart()).count).toBe(0);
  });
});

describe("checking out again before paying", () => {
  it("opens the same order and the same USDT amount, not a second one", async () => {
    await add();
    const before = await stockOf(productId);
    const first = (await checkout().expect(201)).body;
    const a = (await pay(first.id).expect(201)).body;
    const count = (await orders()).length;
    const again = (await checkout().expect(200)).body;
    expect(again.id).toBe(first.id);
    const b = (await pay(again.id).expect(201)).body;
    expect(b.id).toBe(a.id);
    expect(b.usdt.amountUnits).toBe(a.usdt.amountUnits);
    expect(await orders()).toHaveLength(count);
    expect(await stockOf(productId)).toBe(before - 1);
  });

  it("makes one order from two clicks at the same moment", async () => {
    await add();
    const count = (await orders()).length;
    const [a, b] = await Promise.all([checkout(), checkout()]);
    expect([a!.status, b!.status].sort()).toEqual([200, 201]);
    expect(a!.body.id).toBe(b!.body.id);
    expect(await orders()).toHaveLength(count + 1);
  });

  it("replaces the unpaid order when the cart changed, and puts its stock back", async () => {
    const p = await newProduct(10);
    await add(p, 1);
    const first = (await checkout().expect(201)).body;
    await add(p, 2);
    const second = (await checkout().expect(201)).body;
    expect(second.id).not.toBe(first.id);
    const old = await prisma.order.findUniqueOrThrow({ where: { id: first.id }, include: { payment: true } });
    expect([old.status, old.payment?.status]).toEqual(["CANCELLED", "VOID"]);
    expect(await stockOf(p)).toBe(7);
    // a different delivery choice is a different order too
    const third = (await checkout("usdt", { shippingMethod: "express" }).expect(201)).body;
    expect(third.id).not.toBe(second.id);
    expect(await stockOf(p)).toBe(7);
    // and so is pay on delivery
    await checkout("cod").expect(201);
    expect(await stockOf(p)).toBe(7);
    expect((await cart()).count).toBe(0);
  });

  it("never cancels an order that might be on its way to being paid", async () => {
    const p = await newProduct(10);
    await add(p, 1);
    const first = (await checkout().expect(201)).body;
    const attempt = (await pay(first.id).expect(201)).body;
    await add(p, 1);
    const second = (await checkout().expect(201)).body;
    expect(second.id).not.toBe(first.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("PROCESSING");
    await payInFull(attempt);
    expect((await prisma.payment.findUniqueOrThrow({ where: { orderId: first.id } })).status).toBe("PAID");
  });

  it("lets the shopper choose another way to pay for the same order when no USDT was reported", async () => {
    await add();
    const order = (await checkout().expect(201)).body;
    const usdt = (await pay(order.id).expect(201)).body;
    process.env["STRIPE_SECRET_KEY"] = "sk_test_kept";
    process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_kept";
    process.env["STRIPE_API_BASE_URL"] = "http://127.0.0.1:9"; // nothing listens: only the switch itself matters here
    try {
      const res = await pay(order.id, { provider: "STRIPE", stripeMethod: "card" });
      expect(res.body.error.code).not.toBe("ATTEMPT_IN_PROGRESS");
      expect((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: usdt.id } })).status).toBe("CANCELLED");
    } finally {
      for (const n of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_API_BASE_URL"]) delete process.env[n];
    }
    // back to USDT: the amount is still this order's own
    expect((await pay(order.id).expect(201)).body.usdt.amountUnits).toBe(usdt.usdt.amountUnits);
  });

  it("does not switch away from a USDT payment whose transaction was given", async () => {
    await add();
    const order = (await checkout().expect(201)).body;
    const usdt = (await pay(order.id).expect(201)).body;
    await prisma.paymentAttempt.update({ where: { id: usdt.id }, data: { providerReference: randomBytes(32).toString("hex") } });
    process.env["STRIPE_SECRET_KEY"] = "sk_test_kept";
    process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_kept";
    try {
      expect((await pay(order.id, { provider: "STRIPE", stripeMethod: "card" }).expect(409)).body.error.code).toBe("ATTEMPT_IN_PROGRESS");
    } finally {
      for (const n of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]) delete process.env[n];
    }
  });
});

describe("the last ones in stock", () => {
  it("are not sold out to the shopper whose own unpaid order holds them", async () => {
    const p = await newProduct(2);
    await add(p, 2);
    const first = (await checkout().expect(201)).body;
    expect(await stockOf(p)).toBe(0);
    const held = await cart();
    expect(held.blocked).toBe(0);
    expect(held.lines[0]).toMatchObject({ qty: 2, stock: 2 });
    await buyer("patch", `/cart/items/${held.lines[0]!.id}`).send({ qty: 1 }).expect(200);
    await buyer("patch", `/cart/items/${held.lines[0]!.id}`).send({ qty: 2 }).expect(200);
    await buyer("patch", `/cart/items/${held.lines[0]!.id}`).send({ qty: 3 }).expect(409);
    await buyer("post", "/cart/items").send({ productId: p, qty: 1 }).expect(409);
    expect((await checkout().expect(200)).body.id).toBe(first.id);
    // still sold out to everyone else
    await admin("post", "/cart/items").send({ productId: p, qty: 1 }).expect(409);
  });

  it("says which unpaid order is in the way when it cannot be replaced yet", async () => {
    const p = await newProduct(1);
    await add(p, 1);
    const first = (await checkout().expect(201)).body;
    await pay(first.id).expect(201);
    const res = await checkout("usdt", { shippingMethod: "express" }).expect(409);
    expect(res.body.error.code).toBe("UNPAID_ORDER_HOLDS_STOCK");
    expect(res.body.error.message).toContain("My orders");
    expect((await cart()).count).toBe(1);
  });
});

describe("taking items out", () => {
  it("leaves the unpaid order alone, and adding the item again later is a new purchase", async () => {
    await add();
    const first = (await checkout().expect(201)).body;
    const line = (await cart()).lines[0]!;
    await buyer("delete", `/cart/items/${line.id}`).expect(200);
    expect((await cart()).count).toBe(0);
    await add();
    const second = (await checkout().expect(201)).body;
    expect(second.id).not.toBe(first.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("PROCESSING");
    // paying for the old one does not touch the new cart
    await payInFull((await pay(first.id).expect(201)).body);
    expect((await cart()).count).toBe(1);
  });
});
