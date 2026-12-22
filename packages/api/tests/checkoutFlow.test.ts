import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

/** Checkout cases from section 19.2 of the brief, checked against the server's own numbers. */
const app = createApp();
const stamp = Date.now();
const emails = {
  admin: `co-admin-${stamp}@lazaada.test`,
  sellerA: `co-sa-${stamp}@lazaada.test`,
  sellerB: `co-sb-${stamp}@lazaada.test`,
  buyer: `co-buyer-${stamp}@lazaada.test`,
  rival: `co-rival-${stamp}@lazaada.test`,
};
type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let sellerA: ReturnType<typeof as>;
let sellerB: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let rival: ReturnType<typeof as>;
let shopA = "";
let shopB = "";
let a1 = "";
let a2 = "";
let b1 = "";
let lastOne = "";
const address = { name: "Ama Mensah", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };

beforeAll(async () => {
  [admin, sellerA, sellerB, buyer, rival] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, sellerA, sellerB, buyer, rival]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  const apply = (who: typeof admin, name: string) => who("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name, city: "Austin, TX" }).expect(201);
  shopA = (await apply(sellerA, `Co A ${stamp}`)).body.shop.id;
  shopB = (await apply(sellerB, `Co B ${stamp}`)).body.shop.id;
  for (const id of [shopA, shopB]) await admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
  const make = (who: typeof admin, title: string, price: string, stock: number) =>
    who("post", "/seller/products").send({ title: `${title} ${stamp}`, categoryId, price, stock }).expect(201).then((r) => r.body.id as string);
  a1 = await make(sellerA, "Co A1", "12.50", 40);
  a2 = await make(sellerA, "Co A2", "7.25", 40);
  b1 = await make(sellerB, "Co B1", "30.00", 40);
  lastOne = await make(sellerB, "Co last", "9.99", 1);
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  await prisma.order.deleteMany({ where: { userId: { in: ids } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: { in: [shopA, shopB] } } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: [shopA, shopB] } } });
  await prisma.seller.deleteMany({ where: { id: { in: [shopA, shopB] } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const order = (who: typeof buyer, body: Record<string, unknown> = {}) => who("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod", ...body });
const add = (who: typeof buyer, productId: string, qty = 1) => who("post", "/cart/items").send({ productId, qty }).expect(201);

describe("refusing a bad checkout", () => {
  it("refuses an empty cart", async () => {
    const res = await order(buyer).expect(409);
    expect(res.body.error.code).toBe("CART_EMPTY");
  });

  it("refuses missing or malformed delivery details, field by field", async () => {
    await add(buyer, a1);
    const bad: Record<string, unknown>[] = [
      { address: undefined },
      { address: { ...address, name: "" } },
      { address: { ...address, line1: "   " } },
      { address: { ...address, city: "" } },
      { address: { ...address, region: "" } },
      { address: { ...address, phone: "abc" } },
      { address: { ...address, phone: "12" } },
      { address: { ...address, phone: "0240000000; DROP TABLE users" } },
    ];
    for (const b of bad) {
      const res = await order(buyer, b).expect(400);
      expect(res.body.error.code, JSON.stringify(b)).toBe("VALIDATION_ERROR");
    }
    // nothing was ordered and the cart is untouched
    expect(await prisma.order.count({ where: { user: { email: emails.buyer } } })).toBe(0);
    expect((await buyer("get", "/cart").expect(200)).body.itemCount).toBe(1);
  });

  it("refuses an unsupported delivery option or payment method", async () => {
    await order(buyer, { shippingMethod: "drone" }).expect(400);
    await order(buyer, { paymentMethod: "card" }).expect(400);
    await order(buyer, { paymentMethod: "airteltigo" }).expect(400);
  });

  it("needs a signed-in customer (a lapsed session cannot order)", async () => {
    await request(app).post("/api/v1/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod" }).expect(401);
    await request(app).post("/api/v1/orders").set("Authorization", "Bearer not-a-real-token").send({ address, shippingMethod: "standard", paymentMethod: "cod" }).expect(401);
  });

  it("refuses a product that left sale while it sat in the cart", async () => {
    await prisma.product.update({ where: { id: a1 }, data: { status: "ARCHIVED" } });
    const res = await order(buyer).expect(409);
    expect(res.body.error.code).toBe("PRODUCT_UNAVAILABLE");
    await prisma.product.update({ where: { id: a1 }, data: { status: "ACTIVE" } });
  });

  it("refuses an old price: the cart is repriced and the shopper must look again", async () => {
    await prisma.cartItem.updateMany({ where: { cart: { user: { email: emails.buyer } } }, data: { unitPriceMinor: 100n } });
    const res = await order(buyer).expect(409);
    expect(res.body.error.code).toBe("PRICE_CHANGED");
    const again = (await buyer("get", "/cart").expect(200)).body;
    expect(again.subtotal.formatted).toMatch(/12\.50/);
  });
});

describe("a valid, multi-shop checkout", () => {
  it("totals are computed on the server and every item stays with the shop that owns it", async () => {
    await buyer("delete", "/cart").expect(200);
    await add(buyer, a1, 2); // 25.00
    await add(buyer, a2, 1); // 7.25   -> shop A 32.25
    await add(buyer, b1, 1); // 30.00  -> shop B 30.00
    const res = await order(buyer, { shippingMethod: "standard", subtotal: "0.01", total: "0.01", totalMinor: 1 }).expect(201);
    // 62.25 + 5.99 standard delivery + 6.00 tax; nothing sent by the browser changed it
    expect(res.body.subtotal.formatted).toMatch(/62\.25/);
    expect(res.body.shipping.formatted).toMatch(/5\.99/);
    expect(res.body.total.formatted).toMatch(/74\.24/);
    expect(res.body.payment).toMatchObject({ method: "COD", status: "PENDING" });
    expect(res.body.shipments.map((s: { seller: string }) => s.seller).sort()).toEqual([`Co A ${stamp}`, `Co B ${stamp}`]);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: res.body.id }, include: { items: true, shipments: true, payment: true } });
    expect(row.totalMinor).toBe(7424n);
    expect(row.payment?.amountMinor).toBe(7424n);
    expect(row.items).toHaveLength(3);
    for (const item of row.items) {
      const product = await prisma.product.findUniqueOrThrow({ where: { id: item.productId } });
      expect(item.sellerId).toBe(product.sellerId); // never all assigned to one seller
      expect(item.unitPriceMinor).toBe(product.priceMinor); // price snapshot
    }
    expect(row.shipments.map((s) => s.sellerId).sort()).toEqual([shopA, shopB].sort());
    // the commission is frozen on each shipment at order time (10% platform default of that shop's items)
    const ship = Object.fromEntries(row.shipments.map((s) => [s.sellerId, s]));
    expect(ship[shopA]?.commissionMinor).toBe(323n); // 32.25 x 10% = 3.225 -> half away from zero
    expect(ship[shopB]?.commissionMinor).toBe(300n);
    expect(await buyer("get", "/cart").then((r) => r.body.itemCount)).toBe(0);
  });

  it("each shop sees only its own part of that order", async () => {
    const a = (await sellerA("get", "/seller/orders").expect(200)).body.items;
    const b = (await sellerB("get", "/seller/orders").expect(200)).body.items;
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0].total).toBe("32.25");
    expect(b[0].total).toBe("30.00");
    expect(a[0].items.map((i: { title: string }) => i.title)).not.toContain(`Co B1 ${stamp}`);
  });

  it("an administrator sees the whole order with each shop's fulfilment record", async () => {
    const orders = (await admin("get", `/admin/orders?q=${emails.buyer}`).expect(200)).body.items as { shipments: { seller: string }[]; total: string }[];
    const mine = orders.find((o) => o.total === "74.24");
    expect(mine?.shipments.map((s) => s.seller).sort()).toEqual([`Co A ${stamp}`, `Co B ${stamp}`]);
  });

  it("express delivery changes only the delivery charge", async () => {
    await add(buyer, a2, 1);
    const res = await order(buyer, { shippingMethod: "express" }).expect(201);
    expect(res.body.shipping.formatted).toMatch(/14\.99/);
    expect(res.body.total.formatted).toMatch(/28\.24/);
  });

  it("two clicks at once place one order, not two", async () => {
    await add(buyer, a2, 1);
    const [x, y] = await Promise.all([order(buyer), order(buyer)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    expect([x.body.error?.code, y.body.error?.code].filter(Boolean)).toEqual(expect.arrayContaining([expect.stringMatching(/CART_/)]));
  });

  it("two shoppers racing for the last item: exactly one gets it, stock never goes negative", async () => {
    await add(buyer, lastOne, 1);
    await add(rival, lastOne, 1);
    const [x, y] = await Promise.all([order(buyer), order(rival)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const loser = x.status === 409 ? x : y;
    expect(loser.body.error.code).toMatch(/INSUFFICIENT_STOCK|CART_/);
    expect((await prisma.productVariant.findFirstOrThrow({ where: { productId: lastOne } })).stock).toBe(0);
    // Whoever lost the race still has the sold-out item in their cart; clear it so later tests
    // (which share these shoppers) do not depend on who happened to win.
    await prisma.cartItem.deleteMany({ where: { variant: { productId: lastOne } } });
  });
});

describe("saved delivery addresses", () => {
  it("lists each distinct address once, newest first, and reuses a repeated address instead of copying it", async () => {
    await add(buyer, a2, 1);
    await order(buyer, { address: { ...address, line1: "9 Oak Close", city: "Denver", region: "CO", postalCode: "80202" } }).expect(201);
    const { body } = await buyer("get", "/me/addresses").expect(200);
    expect(body.items.length).toBeGreaterThanOrEqual(2);
    expect(body.items[0]).toMatchObject({ line1: "9 Oak Close", city: "Denver", region: "CO", postalCode: "80202" });
    const keys = body.items.map((a: { name: string; line1: string; city: string }) => `${a.name}|${a.line1}|${a.city}`);
    expect(new Set(keys).size).toBe(keys.length);
    // several orders to "1 Ring Rd" share one address row
    expect(await prisma.address.count({ where: { user: { email: emails.buyer }, line1: "1 Ring Rd" } })).toBe(1);
  });

  it("never shows one customer another customer's addresses", async () => {
    const theirs = (await rival("get", "/me/addresses").expect(200)).body.items as { line1: string }[];
    expect(theirs.some((a) => a.line1 === "9 Oak Close")).toBe(false);
    await request(app).get("/api/v1/me/addresses").expect(401);
  });
});

describe("cancelling and retrying", () => {
  it("cancelling an order puts the stock back and voids what was due, and the customer can order again", async () => {
    const before = (await prisma.productVariant.findFirstOrThrow({ where: { productId: a2 } })).stock;
    await add(buyer, a2, 3);
    const placed = (await order(buyer).expect(201)).body;
    expect((await prisma.productVariant.findFirstOrThrow({ where: { productId: a2 } })).stock).toBe(before - 3);
    const cancelled = (await buyer("post", `/orders/${placed.id}/cancel`).expect(200)).body;
    expect(cancelled.status).toBe("CANCELLED");
    expect((await prisma.productVariant.findFirstOrThrow({ where: { productId: a2 } })).stock).toBe(before);
    await buyer("post", `/orders/${placed.id}/cancel`).expect(409); // not twice
    await add(buyer, a2, 1);
    await order(buyer).expect(201);
  });

  it("a customer cannot read or cancel someone else's order", async () => {
    const mine = (await buyer("get", "/orders").expect(200)).body.orders[0];
    await rival("get", `/orders/${mine.id}`).expect(404);
    await rival("post", `/orders/${mine.id}/cancel`).expect(404);
  });
});
