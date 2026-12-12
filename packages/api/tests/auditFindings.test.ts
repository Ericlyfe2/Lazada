import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { clearRateCache, resolveContext } from "../src/modules/currency/service.js";
import { signUp } from "./signUp.js";

// Faults found by the independent audit of the admin area, each with the case that exposed it,
// plus replay and cross-account attacks on the money paths.
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "buyer", "other"].map((n) => `af-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch" | "put" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
type Caller = ReturnType<typeof as>;
let admin: Caller, shopA: Caller, shopB: Caller, buyer: Caller, other: Caller;
const shop = { a: "", b: "" };
const product = { a: "", b: "" };
let categoryId = "";

/** A paid-by-hand order of one item from each shop. Returns the order id. */
async function orderBoth(qtyA = 2): Promise<string> {
  await buyer("post", "/cart/items").send({ productId: product.a, qty: qtyA }).expect(201);
  await buyer("post", "/cart/items").send({ productId: product.b, qty: 1 }).expect(201);
  return (await buyer("post", "/orders").send({ address }).expect(201)).body.id;
}
const stockOf = async (productId: string) => (await prisma.productVariant.findFirstOrThrow({ where: { productId } })).stock;
const shipmentsOf = (orderId: string) => prisma.shipment.findMany({ where: { orderId }, orderBy: { sellerId: "asc" } });

beforeAll(async () => {
  [admin, shopA, shopB, buyer, other] = (await Promise.all(emails.map(signUp))).map(as) as [Caller, Caller, Caller, Caller, Caller];
  for (const who of [admin, shopA, shopB, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  categoryId = (await prisma.category.findFirstOrThrow()).id;
  for (const [key, who] of [["a", shopA], ["b", shopB]] as const) {
    shop[key] = (await who("post", "/seller/apply").send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `AF ${key} ${stamp}`, city: "Accra" }).expect(201)).body.shop.id;
    await admin("patch", `/admin/sellers/${shop[key]}`).send({ status: "APPROVED" }).expect(200);
    product[key] = (await who("post", "/seller/products").send({ title: `AF item ${key} ${stamp}`, categoryId, price: "10.00", stock: 20 }).expect(201)).body.id;
  }
});

afterAll(async () => {
  const ids = [shop.a, shop.b].filter(Boolean);
  const users = await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: users.map((u) => u.id) } } });
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: ids } } });
  await prisma.seller.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("a price must be more than zero", () => {
  it("is refused when an admin or a shop creates or edits a product", async () => {
    const body = { title: `Free ${stamp}`, categoryId, price: "0.00", stock: 5 };
    expect((await admin("post", "/admin/products").send({ ...body, sellerId: shop.a }).expect(400)).body.error.code).toBe("VALIDATION_ERROR");
    await shopA("post", "/seller/products").send(body).expect(400);
    await admin("patch", `/admin/products/${product.a}`).send({ price: "0" }).expect(400);
    await shopA("patch", `/seller/products/${product.a}`).send({ price: "0.00" }).expect(400);
    await admin("patch", `/admin/products/${product.a}`).send({ compareAt: "0.00" }).expect(400);
    // the price is unchanged and a real one still works
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product.a } })).priceMinor).toBe(1000n);
    await admin("patch", `/admin/products/${product.a}`).send({ price: "10.00", compareAt: null }).expect(200);
  });
});

describe("refunding a whole order", () => {
  it("cancels what was never sent, puts its stock back, and leaves what was sent alone", async () => {
    const orderId = await orderBoth(2);
    expect([await stockOf(product.a), await stockOf(product.b)]).toEqual([18, 19]);
    const parcels = await shipmentsOf(orderId);
    const a = parcels.find((x) => x.sellerId === shop.a)!;
    const b = parcels.find((x) => x.sellerId === shop.b)!;
    await shopA("patch", `/seller/orders/${a.id}`).send({ status: "SHIPPED" }).expect(200);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `AF-IN-${orderId}` }).expect(200);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "REFUNDED", reference: `AF-RF-${orderId}` }).expect(200);

    const after = await prisma.shipment.findMany({ where: { orderId } });
    expect(after.find((s) => s.id === a.id)!.status).toBe("SHIPPED"); // already sent: someone must return it
    expect(after.find((s) => s.id === b.id)!.status).toBe("CANCELLED"); // never sent: cancelled by the refund
    expect(await stockOf(product.b)).toBe(20); // came back
    expect(await stockOf(product.a)).toBe(18); // still out with the customer
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("SHIPPED");
    // the shop whose parcel is still out is not owed anything for a refunded order
    expect((await shopA("get", "/seller/earnings").expect(200)).body).toMatchObject({ due: "0.00", waiting: "0.00" });
  });

  it("marks an order with nothing sent as cancelled, not processing", async () => {
    const orderId = await orderBoth(1);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `AF2-IN-${orderId}` }).expect(200);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "REFUNDED", reference: `AF2-RF-${orderId}` }).expect(200);
    const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { shipments: true, payment: true } });
    expect(o.status).toBe("CANCELLED");
    expect(o.shipments.map((s) => s.status)).toEqual(["CANCELLED", "CANCELLED"]);
    expect(o.payment!.status).toBe("REFUNDED");
    // and nobody can now send it
    await shopA("patch", `/seller/orders/${o.shipments[0]!.id}`).send({ status: "SHIPPED" }).expect(409);
  });

  it("records the refund once when it is sent twice at the same moment", async () => {
    const orderId = await orderBoth(1);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `AF3-IN-${orderId}` }).expect(200);
    const refund = (ref: string) => admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "REFUNDED", reference: ref });
    const codes = (await Promise.all([refund(`AF3-A-${orderId}`), refund(`AF3-B-${orderId}`)])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409]);
    expect(await prisma.refund.count({ where: { orderId } })).toBe(1);
    expect(await prisma.paymentEvent.count({ where: { orderId, status: "REFUNDED" } })).toBe(1);
    // stock came back once, not twice
    expect(await stockOf(product.b)).toBeLessThanOrEqual(20);
  });
});

describe("commission already charged never moves", () => {
  it("keeps an order's rate and amount when the platform rate changes, and applies the new rate to the next order", async () => {
    const current = (await prisma.commissionRate.findFirst({ orderBy: { createdAt: "desc" } }))?.bps ?? 1000;
    try {
      await admin("put", "/admin/commission").send({ percent: 10 }).expect(200);
      const first = await orderBoth(1); // shop prices 10.00: 10% = 1.00
      const before = (await shipmentsOf(first)).map((s) => [s.commissionBps, s.commissionMinor]);
      expect(before).toEqual([[1000, 100n], [1000, 100n]]);
      await admin("put", "/admin/commission").send({ percent: 20 }).expect(200);
      expect((await shipmentsOf(first)).map((s) => [s.commissionBps, s.commissionMinor])).toEqual(before);
      const second = await orderBoth(1);
      expect((await shipmentsOf(second)).map((s) => [s.commissionBps, s.commissionMinor])).toEqual([[2000, 200n], [2000, 200n]]);
    } finally {
      await admin("put", "/admin/commission").send({ percent: current / 100 }).expect(200);
    }
  });
});

describe("other people's orders and parcels", () => {
  it("a shopper cannot read or cancel someone else's order", async () => {
    const orderId = await orderBoth(1);
    await other("get", `/orders/${orderId}`).expect(404);
    await other("post", `/orders/${orderId}/cancel`).expect(404);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PROCESSING");
    expect((await other("get", "/orders").expect(200)).body.orders).toEqual([]);
  });

  it("a shop cannot move another shop's parcel or edit its product", async () => {
    const orderId = await orderBoth(1);
    const theirs = (await shipmentsOf(orderId)).find((s) => s.sellerId === shop.a)!;
    await shopB("patch", `/seller/orders/${theirs.id}`).send({ status: "SHIPPED" }).expect(404);
    await shopB("patch", `/seller/products/${product.a}`).send({ title: "Hijacked" }).expect(404);
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe("PROCESSING");
    expect((await shopB("get", "/seller/orders").expect(200)).body.items.some((i: { id: string }) => i.id === theirs.id)).toBe(false);
  });

  it("an amount typed into a refund or payout request is checked against the books, not trusted", async () => {
    const orderId = await orderBoth(1);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `AF4-IN-${orderId}` }).expect(200);
    // nothing was cancelled, so nothing is owed back: a made-up refund is refused
    expect((await admin("post", `/admin/orders/${orderId}/refunds`).send({ amount: "5.00", reference: `AF4-X-${orderId}` }).expect(409)).body.error.code).toBe("NOTHING_DUE");
    expect((await admin("post", "/admin/payouts").send({ sellerId: shop.a, amount: "9999.00", reference: `AF4-P-${orderId}` }).expect(409)).body.error.code).toMatch(/NOTHING_DUE|AMOUNT_CHANGED/);
    expect(await prisma.refund.count({ where: { orderId } })).toBe(0);
  });
});

describe("the admin log", () => {
  it("shows an earlier value for an edit, and none for something that was added", async () => {
    const orderId = await orderBoth(1);
    await admin("patch", `/admin/orders/${orderId}/payment`).send({ status: "PAID", reference: `AF5-IN-${orderId}` }).expect(200);
    await admin("patch", `/admin/shipments/${(await shipmentsOf(orderId))[0]!.id}`).send({ status: "CANCELLED" }).expect(200);
    await admin("post", `/admin/orders/${orderId}/refunds`).send({ amount: "10.00", reference: `AF5-RF-${orderId}` }).expect(201);
    const rows = await prisma.adminAction.findMany({ where: { action: { contains: orderId } }, orderBy: { createdAt: "asc" } });
    const edit = rows.find((r) => r.action.startsWith("PATCH") && r.action.includes("/payment"))!;
    expect(edit.before).toEqual({ status: "PENDING", reference: null });
    const add = rows.find((r) => r.action.startsWith("POST") && r.action.includes("/refunds"))!;
    expect(add.before).toBeNull();
    expect(add.changes).toMatchObject({ amount: "10.00" });
  });
});

describe("the rate in force", () => {
  it("is the newest row even when two rows share a moment", async () => {
    const at = new Date(Date.now() + 60_000);
    const rows = [] as bigint[];
    try {
      for (const rateScaled of [123_456n, 654_321n]) rows.push((await prisma.fxRate.create({ data: { base: "USD", quote: "GBP", rateScaled, source: "audit-test", fetchedAt: at } })).id);
      await clearRateCache("GBP");
      expect((await resolveContext("GBP")).rateScaled).toBe(654_321n);
      const listed = (await admin("get", "/admin/fx-rates").expect(200)).body.items as { id: string; source: string }[];
      const mine = listed.filter((r) => r.source === "audit-test").map((r) => r.id);
      expect(mine).toEqual([rows[1]!.toString(), rows[0]!.toString()]);
    } finally {
      await prisma.fxRate.deleteMany({ where: { id: { in: rows } } });
      await clearRateCache("GBP");
    }
  });
});
