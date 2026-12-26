import request from "supertest";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { startFakeTronscan, markPaid, type FakeTronscan } from "../../../scripts/fake-tronscan.mjs";
import { signUp } from "./signUp.js";

/**
 * Vouchers: the owner sets the amount, the minimum order, the budget and the dates; a shopper claims one and uses it once.
 * Two shops sell the cart ($30.00 and $20.00), so a part of the order can be cancelled. Delivery is $5.99 and the fee $6.00.
 */
const app = createApp();
const stamp = Date.now();
const OUR = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const names = ["admin", "shopA", "shopB", "buyer", "rival", "c1", "c2", "c3", "c4", "c5", "c6"] as const;
const email = (n: string) => `voucher-${n}-${stamp}@lazaada.test`;
const ENV: Record<string, string> = {
  PAYMENTS_LIVE: "true", USDT_PAYMENTS_ENABLED: "true", TRON_RECEIVING_ADDRESS: OUR, TRON_RISK_REVIEW: "completed", TRON_REQUIRED_CONFIRMATIONS: "19",
  FLASHCOIN_PAYMENTS_ENABLED: "false", ALLOW_GHS_WALLETS: "false", PAY_ON_DELIVERY: "true",
};
const was: Record<string, string | undefined> = {};

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
type Caller = ReturnType<typeof as>;
const who = {} as Record<(typeof names)[number], Caller>;
const shops: string[] = [];
const products: string[] = [];
const made: string[] = [];
let tron: FakeTronscan;

beforeAll(async () => {
  tron = await startFakeTronscan(0);
  for (const [k, v] of Object.entries({ ...ENV, TRON_API_BASE_URL: tron.url })) { was[k] = process.env[k]; process.env[k] = v; }
  const tokens = await Promise.all(names.map((n) => signUp(email(n))));
  names.forEach((n, i) => (who[n] = as(tokens[i]!)));
  for (const n of names) await who[n]("get", "/me").expect(200);
  await prisma.user.update({ where: { email: email("admin") }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [i, n] of (["shopA", "shopB"] as const).entries()) {
    const id = (await who[n]("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name: `Voucher ${n} ${stamp}`, city: "Austin, TX" }).expect(201)).body.shop.id;
    shops.push(id);
    await who.admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
    products.push((await who[n]("post", "/seller/products").send({ title: `Voucher item ${n} ${stamp}`, categoryId, price: i === 0 ? "30.00" : "20.00", stock: 500 }).expect(201)).body.id);
  }
});

afterAll(async () => {
  const ids = (await prisma.user.findMany({ where: { email: { in: names.map(email) } }, select: { id: true } })).map((u) => u.id);
  const orders = (await prisma.order.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((o) => o.id);
  await prisma.financialLedgerEntry.deleteMany({ where: { orderId: { in: orders } } });
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.voucher.deleteMany({ where: { id: { in: made } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: { in: shops } } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: shops } } });
  await prisma.payout.deleteMany({ where: { sellerId: { in: shops } } });
  await prisma.seller.deleteMany({ where: { id: { in: shops } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await tron.close();
  for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await prisma.$disconnect();
  redis.disconnect();
});

beforeEach(async () => {
  await who.buyer("delete", "/cart").expect(200);
});

let n = 0;
const uniq = () => `${stamp}-${(n += 1)}`;
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const terms = (over: object = {}) => ({ name: `Voucher ${uniq()}`, discount: "10.00", minOrder: "40.00", budget: "100.00", startsAt: inDays(-1), endsAt: inDays(7), ...over });
const create = async (over: object = {}) => {
  const v = (await who.admin("post", "/admin/vouchers").send(terms(over)).expect(201)).body as { id: string; status: string; limit: number };
  made.push(v.id);
  return v;
};
const claim = (id: string, by: Caller = who.buyer) => by("post", `/vouchers/${id}/claim`);
const claimed = async (over: object = {}) => {
  const v = await create(over);
  await claim(v.id).expect(200);
  return v.id;
};
const fill = async (by: Caller = who.buyer) => { for (const productId of products) await by("post", "/cart/items").send({ productId, qty: 1 }).expect(201); };
const checkout = (voucherId?: string, more: object = {}, by: Caller = who.buyer) =>
  by("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod", ...(voucherId ? { voucherId } : {}), ...more });
type Seen = { id: string; state: string; orderId: string | null; discount: { baseMinor: number } };
const list = async (by: Caller = who.buyer) => (await by("get", "/vouchers").expect(200)).body.items as Seen[];
const seen = async (id: string, by: Caller = who.buyer) => (await list(by)).find((v) => v.id === id);
const adminView = async (id: string) => ((await who.admin("get", "/admin/vouchers").expect(200)).body.items as { id: string; claimed: number; used: number; given: string; status: string; budget: string }[]).find((v) => v.id === id)!;
const code = (r: { body: { error: { code: string } } }) => r.body.error.code;
const adminOrder = async (id: string) => (await who.admin("get", `/admin/orders?q=${id}`).expect(200)).body.items[0];
const shipmentsOf = (orderId: string) => prisma.shipment.findMany({ where: { orderId }, orderBy: { commissionMinor: "desc" } }); // shop A first
const moveTo = async (shipmentId: string, ...to: string[]) => { for (const status of to) await who.admin("patch", `/admin/shipments/${shipmentId}`).send({ status }).expect(200); };
const markPaidByHand = (orderId: string) => who.admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `V-${uniq()}` }).expect(200);

describe("the owner sets a voucher up", () => {
  it("keeps the amount, minimum, budget and dates, and says how many shoppers can have one", async () => {
    const v = await create();
    expect(v).toMatchObject({ discount: "10.00", minOrder: "40.00", budget: "100.00", limit: 10, claimed: 0, used: 0, given: "0.00", status: "LIVE", createdBy: email("admin") });
    expect((await create({ startsAt: inDays(1) })).status).toBe("SCHEDULED");
  });

  it("refuses terms that could cost more than was meant", async () => {
    const bad = async (over: object) => expect((await who.admin("post", "/admin/vouchers").send(terms(over))).status).toBe(400);
    await bad({ minOrder: "9.99" }); // the discount would be more than the order
    await bad({ budget: "9.99" }); // not enough for one shopper
    await bad({ endsAt: inDays(-2) });
    await bad({ startsAt: inDays(-3), endsAt: inDays(-2) }); // already over
    await bad({ discount: "0" });
    await bad({ discount: "1.005" });
    await bad({ discount: undefined });
  });

  it("can be paused, topped up and given a new end date, and the log keeps what it was before", async () => {
    const id = await claimed({ budget: "20.00" });
    await claim(id, who.rival).expect(200);
    const patch = (body: object) => who.admin("patch", `/admin/vouchers/${id}`).send(body);
    expect(code(await patch({ budget: "10.00" }).expect(409))).toBe("BUDGET_TOO_LOW"); // two shoppers hold $20.00
    expect((await patch({ budget: "30.00" }).expect(200)).body).toMatchObject({ budget: "30.00", limit: 3, claimed: 2 });
    expect((await patch({ paused: true }).expect(200)).body.status).toBe("PAUSED");
    expect((await patch({ paused: false }).expect(200)).body.status).toBe("LIVE");
    await patch({ endsAt: inDays(-5) }).expect(409); // before it starts
    const log = await prisma.adminAction.findFirstOrThrow({ where: { entityType: "vouchers", entityId: id, action: { startsWith: "PATCH" }, status: 200 }, orderBy: { createdAt: "asc" } });
    expect(log).toMatchObject({ changes: { budget: "30.00" }, before: { budget: "20.00" } });
    await who.admin("patch", "/admin/vouchers/nope").send({ paused: true }).expect(404);
    await patch({ discount: "50.00" }).expect(400); // the terms shoppers claimed never change
  });
});

describe("claiming", () => {
  it("shows live vouchers to everyone, but only a signed-in shopper can claim one", async () => {
    const live = await create();
    const later = await create({ startsAt: inDays(1) });
    const guest = (await request(app).get("/api/v1/vouchers").expect(200)).body.items as Seen[];
    expect(guest.find((v) => v.id === live.id)).toMatchObject({ state: "OPEN", discount: { baseMinor: 1000 } });
    expect(guest.some((v) => v.id === later.id)).toBe(false);
    await request(app).post(`/api/v1/vouchers/${live.id}/claim`).expect(401);
    expect(code(await claim(later.id).expect(409))).toBe("VOUCHER_NOT_STARTED");
    await claim("nope").expect(404);
  });

  it("gives each shopper one, however often they press", async () => {
    const v = await create();
    await Promise.all([claim(v.id), claim(v.id), claim(v.id)].map((r) => r.expect(200)));
    expect(await seen(v.id)).toMatchObject({ state: "READY" });
    expect((await seen(v.id, who.rival))?.state).toBe("OPEN");
    expect((await adminView(v.id)).claimed).toBe(1);
  });

  it("never promises more than the budget, even when everyone claims at once", async () => {
    const v = await create({ budget: "39.99" }); // three at $10.00
    const answers = await Promise.all((["c1", "c2", "c3", "c4", "c5", "c6"] as const).map((c) => claim(v.id, who[c])));
    expect(answers.filter((r) => r.status === 200)).toHaveLength(3);
    for (const r of answers.filter((x) => x.status !== 200)) expect([r.status, code(r)]).toEqual([409, "VOUCHER_GONE"]);
    expect(await adminView(v.id)).toMatchObject({ claimed: 3, status: "ALL_CLAIMED" });
    expect((await seen(v.id))?.state).toBe("GONE");
    // the database refuses it too, whatever the code does
    await expect(prisma.voucher.update({ where: { id: v.id }, data: { claimedCount: { increment: 1 } } })).rejects.toThrow();
  });

  it("stops when it is paused or over", async () => {
    const v = await create();
    await who.admin("patch", `/admin/vouchers/${v.id}`).send({ paused: true }).expect(200);
    expect(code(await claim(v.id).expect(409))).toBe("VOUCHER_PAUSED");
    expect(await seen(v.id)).toBeUndefined();
    const over = await create();
    await prisma.voucher.update({ where: { id: over.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    expect(code(await claim(over.id).expect(409))).toBe("VOUCHER_ENDED");
    expect(await seen(over.id)).toBeUndefined();
  });
});

describe("using one at checkout", () => {
  it("shows the lower total in the cart, or what is missing", async () => {
    const id = await claimed();
    const quote = async () => (await who.buyer("get", `/cart?voucherId=${id}`).expect(200)).body;
    await who.buyer("post", "/cart/items").send({ productId: products[0], qty: 1 }).expect(201);
    const short = await quote();
    expect(short.voucher).toMatchObject({ id, problem: "Add $10.00 more to use this voucher." });
    expect(short.shippingOptions[0].discount.baseMinor).toBe(0);
    await who.buyer("post", "/cart/items").send({ productId: products[1], qty: 1 }).expect(201);
    const full = await quote();
    expect(full.voucher).toMatchObject({ id, problem: null });
    for (const o of full.shippingOptions) {
      expect(o.discount.baseMinor).toBe(1000);
      expect(o.charged.baseMinor).toBe(5000 + o.shipping.baseMinor + 600 - 1000);
      expect(o.total.baseMinor).toBe(o.charged.baseMinor);
    }
    const plain = (await who.buyer("get", "/cart").expect(200)).body;
    expect(plain.voucher).toBeNull();
    expect(plain.shippingOptions[0].discount.baseMinor).toBe(0);
  });

  it("takes the discount off what is charged, and shows it on the order, receipt and invoice", async () => {
    const id = await claimed({ name: `Welcome ${stamp}` });
    await fill();
    const order = (await checkout(id).expect(201)).body;
    expect(order).toMatchObject({ discount: { baseMinor: 1000 }, voucher: `Welcome ${stamp}`, subtotal: { baseMinor: 5000 }, total: { baseMinor: 5199 }, charged: { baseMinor: 5199 }, payment: { amount: { baseMinor: 5199 } } });
    expect((await who.buyer("get", `/orders/${order.id}/receipt`).expect(200)).body).toMatchObject({ discount: { baseMinor: 1000 }, voucher: `Welcome ${stamp}`, total: { baseMinor: 5199 } });
    expect((await who.admin("get", `/admin/invoices/${order.id}`).expect(200)).body).toMatchObject({ subtotal: "50.00", shipping: "5.99", tax: "6.00", discount: "10.00", voucher: `Welcome ${stamp}`, total: "51.99", removed: "0.00", balanceDue: "51.99" });
    expect(await seen(id)).toMatchObject({ state: "USED", orderId: order.id });
    expect(await adminView(id)).toMatchObject({ used: 1, given: "10.00" });
  });

  it("adds up in cedis as well", async () => {
    const id = await claimed({ discount: "3.33" });
    await fill();
    const quote = (await who.buyer("get", `/cart?voucherId=${id}`).set("X-Currency", "GHS").expect(200)).body;
    const order = (await checkout(id).set("X-Currency", "GHS").expect(201)).body;
    const d = (m: { displayMinor: number }) => m.displayMinor;
    expect(d(order.subtotal) + d(order.shipping) + d(order.tax) - d(order.discount)).toBe(d(order.total));
    expect(d(quote.shippingOptions[0].total)).toBe(d(order.total));
    expect(order.total.displayCurrency).toBe("GHS");
  });

  it("works once", async () => {
    const id = await claimed();
    await fill();
    await checkout(id).expect(201);
    await fill();
    expect(code(await checkout(id).expect(409))).toBe("VOUCHER_USED");
    expect((await who.buyer("get", "/cart").expect(200)).body.itemCount).toBe(2);
    // and the database refuses a second live order with it, whatever the code does
    const { userId } = await prisma.order.findFirstOrThrow({ where: { voucherId: id } });
    await expect(prisma.order.create({ data: { userId, voucherId: id, discountMinor: 1000n, status: "PROCESSING", subtotalMinor: 5000n, shippingMinor: 0n, totalMinor: 4000n, displayCurrency: "USD", fxRateScaled: 100_000_000n } })).rejects.toThrow();
  });

  it("is refused when it is not theirs, the order is too small, or it was stopped, and no order is made", async () => {
    const stranger = await create();
    const mine = await claimed();
    const count = () => prisma.order.count({ where: { user: { email: email("buyer") } } });
    const before = await count();
    await who.buyer("post", "/cart/items").send({ productId: products[1], qty: 1 }).expect(201);
    expect(code(await checkout(mine).expect(409))).toBe("VOUCHER_MINIMUM");
    await who.buyer("post", "/cart/items").send({ productId: products[0], qty: 1 }).expect(201);
    expect(code(await checkout(stranger.id).expect(409))).toBe("VOUCHER_NOT_CLAIMED");
    await who.admin("patch", `/admin/vouchers/${mine}`).send({ paused: true }).expect(200);
    expect(code(await checkout(mine).expect(409))).toBe("VOUCHER_PAUSED");
    expect((await seen(mine))?.state).toBe("PAUSED");
    await prisma.voucher.update({ where: { id: mine }, data: { paused: false, endsAt: new Date(Date.now() - 1000) } });
    expect(code(await checkout(mine).expect(409))).toBe("VOUCHER_ENDED");
    expect((await seen(mine))?.state).toBe("ENDED");
    expect(await count()).toBe(before);
  });

  it("comes back when the order is cancelled before anything is sent", async () => {
    const id = await claimed();
    await fill();
    const first = (await checkout(id).expect(201)).body;
    await who.buyer("post", `/orders/${first.id}/cancel`).expect(200);
    expect(await seen(id)).toMatchObject({ state: "READY", orderId: null });
    expect((await adminView(id)).used).toBe(0);
    await fill();
    await checkout(id).expect(201);
  });
});

describe("an online order that is not paid yet", () => {
  const usdt = { paymentMethod: "usdt" };
  const start = (orderId: string) => who.buyer("post", `/orders/${orderId}/payments`).send({ provider: "USDT_TRC20", idempotencyKey: `v-${uniq()}` });

  it("is opened again with the same voucher, and lets it go when the shopper changes their mind", async () => {
    const id = await claimed();
    await fill();
    const first = (await checkout(id, usdt).expect(201)).body;
    expect(await seen(id)).toMatchObject({ state: "HELD", orderId: first.id });
    expect((await who.buyer("get", `/cart?voucherId=${id}`).expect(200)).body.voucher.problem).toBeNull();
    expect((await checkout(id, usdt).expect(200)).body.id).toBe(first.id);
    const plain = (await checkout(undefined, usdt).expect(201)).body;
    expect(plain.id).not.toBe(first.id);
    expect(plain.total.baseMinor).toBe(6199);
    expect((await seen(id))?.state).toBe("READY");
    expect((await checkout(id, usdt).expect(201)).body.total.baseMinor).toBe(5199);
  });

  it("keeps the voucher while its payment may still arrive", async () => {
    const id = await claimed();
    await fill();
    const first = (await checkout(id, usdt).expect(201)).body;
    await start(first.id).expect(201);
    await who.buyer("post", "/cart/items").send({ productId: products[0], qty: 1 }).expect(201); // a different cart now
    expect(code(await checkout(id, usdt).expect(409))).toBe("VOUCHER_IN_USE");
    await checkout(undefined, usdt).expect(201);
  });

  it("asks the provider for the lower amount and books who pays for the discount", async () => {
    const id = await claimed();
    await fill();
    const order = (await checkout(id, usdt).expect(201)).body;
    const attempt = (await start(order.id).expect(201)).body;
    expect(attempt.amount).toBe("51.99");
    const hash = randomBytes(32).toString("hex");
    markPaid(tron.state, hash, OUR, attempt.usdt.amountUnits);
    expect((await who.buyer("post", `/payments/attempts/${attempt.id}/txid`).send({ txid: hash }).expect(200)).body.status).toBe("SUCCEEDED");
    const booked = Object.fromEntries((await prisma.financialLedgerEntry.findMany({ where: { orderId: order.id } })).map((e) => [e.type, e.amountMinor]));
    // the shops get what they would have got without the voucher: $50.00 less 10%
    expect(booked).toEqual({ COLLECTION: 5199n, VOUCHER: 1000n, COMMISSION: 500n, DELIVERY_FEE: 599n, TAX: 600n, SELLER_PAYABLE: 4500n });
    expect((await who.admin("get", "/admin/payments/reconciliation").expect(200)).body.findings.filter((f: { orderId: string }) => f.orderId === order.id)).toEqual([]);
    // it is used now, and the next cart says so before anything is placed
    await fill();
    expect(await seen(id)).toMatchObject({ state: "USED", orderId: order.id });
    const next = (await who.buyer("get", `/cart?voucherId=${id}`).expect(200)).body;
    expect(next.voucher.problem).toBe("You have already used this voucher.");
    expect(next.shippingOptions[0].discount.baseMinor).toBe(0);
  });
});

describe("money after the order", () => {
  it("is paid for by Lazaada, not by the shops", async () => {
    const totals = async () => (await who.admin("get", "/admin/finance").expect(200)).body.totals;
    const before = await totals();
    const id = await claimed();
    await fill();
    const order = (await checkout(id).expect(201)).body;
    await markPaidByHand(order.id);
    for (const s of await shipmentsOf(order.id)) await moveTo(s.id, "SHIPPED", "DELIVERED");
    const after = await totals();
    const more = (k: string) => (Number(after[k]) - Number(before[k])).toFixed(2);
    expect({ collected: more("collected"), vouchers: more("vouchers"), commission: more("commissionEarned"), delivery: more("deliveryFees"), tax: more("tax"), shops: more("sellerShare"), toRefund: more("toRefund") })
      .toEqual({ collected: "51.99", vouchers: "10.00", commission: "5.00", delivery: "5.99", tax: "6.00", shops: "45.00", toRefund: "0.00" });
    expect((await who.shopA("get", "/seller/earnings").expect(200)).body.due).toBe("27.00");
  });

  it("gives back exactly what was paid for a cancelled part, and never more than was paid", async () => {
    const id = await claimed();
    await fill();
    const order = (await checkout(id).expect(201)).body;
    await markPaidByHand(order.id);
    const [a, b] = await shipmentsOf(order.id);
    await moveTo(b!.id, "CANCELLED");
    expect((await adminOrder(order.id)).refundDue).toBe("16.00"); // the $20.00 item cost them $16.00
    await who.admin("post", `/admin/orders/${order.id}/refunds`).send({ amount: "16.00", reference: `V-${uniq()}` }).expect(201);
    expect((await adminOrder(order.id)).refundDue).toBe("0.00");
    expect((await seen(id))?.state).toBe("USED");
    await moveTo(a!.id, "CANCELLED");
    expect((await adminOrder(order.id)).refundDue).toBe("35.99"); // the rest: $51.99 in all
    expect((await seen(id))?.state).toBe("READY"); // nothing was ever sent
  });

  it("lowers what is still to pay by the same share", async () => {
    const id = await claimed({ discount: "9.99" });
    await fill();
    const order = (await checkout(id).expect(201)).body;
    const [, b] = await shipmentsOf(order.id);
    await moveTo(b!.id, "CANCELLED");
    const { payment } = await adminOrder(order.id);
    expect(payment.amount).toBe("35.99"); // $30.00 - $6.00 (its share of $9.99, rounded in the shopper's favour) + $11.99
    expect((await who.admin("get", `/admin/invoices/${order.id}`).expect(200)).body).toMatchObject({ discount: "9.99", removed: "16.01", balanceDue: "35.99" });
  });
});

describe("an order with a part cancelled before it is paid online", () => {
  // shop A keeps $30.00 of the $50.00, so Lazaada's 10% is $3.00 and shop A is owed $27.00, voucher or not
  it.each([
    { name: "without a voucher", voucher: false, pays: "41.99", booked: { COLLECTION: 4199n, COMMISSION: 300n, DELIVERY_FEE: 599n, TAX: 600n, SELLER_PAYABLE: 2700n } },
    { name: "with one", voucher: true, pays: "35.99", booked: { COLLECTION: 3599n, VOUCHER: 600n, COMMISSION: 300n, DELIVERY_FEE: 599n, TAX: 600n, SELLER_PAYABLE: 2700n } },
  ])("books commission only on what is still being sold, $name", async ({ voucher, pays, booked }) => {
    const id = voucher ? await claimed() : undefined;
    await fill();
    const order = (await checkout(id, { paymentMethod: "usdt" }).expect(201)).body;
    await moveTo((await shipmentsOf(order.id))[1]!.id, "CANCELLED");
    const attempt = (await who.buyer("post", `/orders/${order.id}/payments`).send({ provider: "USDT_TRC20", idempotencyKey: `v-${uniq()}` }).expect(201)).body;
    expect(attempt.amount).toBe(pays);
    const hash = randomBytes(32).toString("hex");
    markPaid(tron.state, hash, OUR, attempt.usdt.amountUnits);
    expect((await who.buyer("post", `/payments/attempts/${attempt.id}/txid`).send({ txid: hash }).expect(200)).body.status).toBe("SUCCEEDED");
    expect(Object.fromEntries((await prisma.financialLedgerEntry.findMany({ where: { orderId: order.id } })).map((e) => [e.type, e.amountMinor]))).toEqual(booked);
  });
});

describe("the Account page", () => {
  it("counts what can be claimed and what is ready to use", async () => {
    const counts = async () => (await who.rival("get", "/me/account-summary").expect(200)).body.vouchers;
    const before = await counts();
    const v = await create();
    expect(await counts()).toEqual({ ready: before.ready, open: before.open + 1 });
    await claim(v.id, who.rival).expect(200);
    expect(await counts()).toEqual({ ready: before.ready + 1, open: before.open });
  });
});
