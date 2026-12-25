import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

/**
 * Everything the Account page shows belongs to one signed-in customer. Two customers and two shops are used throughout,
 * so each list is checked both for what it holds and for what it must never hold.
 */
const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const emails = ["admin", "sellera", "sellerb", "ann", "ben"].map((n) => `hub-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
type Who = ReturnType<typeof as>;
let admin: Who, sellerA: Who, sellerB: Who, ann: Who, ben: Who;
let annId = "";
let benId = "";
let shopA = "";
let shopB = "";
/** a1..a4 are sold by shop A, b1 by shop B. */
const p: Record<string, { id: string; slug: string; title: string }> = {};

beforeAll(async () => {
  [admin, sellerA, sellerB, ann, ben] = (await Promise.all(emails.map(signUp))).map(as) as [Who, Who, Who, Who, Who];
  for (const who of [admin, sellerA, sellerB]) await who("get", "/me").expect(200);
  annId = (await ann("get", "/me").expect(200)).body.id;
  benId = (await ben("get", "/me").expect(200)).body.id;
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  const apply = async (who: Who, name: string) => (await who("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name, city: "Austin, TX" }).expect(201)).body.shop.id as string;
  shopA = await apply(sellerA, `Hub A ${stamp}`);
  shopB = await apply(sellerB, `Hub B ${stamp}`);
  for (const id of [shopA, shopB]) await admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
  for (const key of ["a1", "a2", "a3", "a4", "b1"]) {
    const title = `Hub ${key} ${stamp}`;
    const made = await (key.startsWith("a") ? sellerA : sellerB)("post", "/seller/products").send({ title, categoryId, price: "10.00", stock: 50 }).expect(201);
    p[key] = { id: made.body.id, slug: made.body.slug, title };
  }
});

afterAll(async () => {
  const users = (await prisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } })).map((u) => u.id);
  await prisma.supportTicket.deleteMany({ where: { userId: { in: users } } });
  await prisma.walletTransaction.deleteMany({ where: { userId: { in: users } } });
  await prisma.order.deleteMany({ where: { userId: { in: users } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: { in: [shopA, shopB] } } } } });
  await prisma.product.deleteMany({ where: { sellerId: { in: [shopA, shopB] } } });
  await prisma.seller.deleteMany({ where: { id: { in: [shopA, shopB] } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const slugs = (body: { items: { slug: string }[] }) => body.items.map((i) => i.slug);
const setStatus = (key: string, status: "ACTIVE" | "ARCHIVED") => prisma.product.update({ where: { id: p[key]!.id }, data: { status } });

/** Buys one of each product and returns the order. */
async function buy(who: Who, keys: string[], paymentMethod: "cod" | "mtn" = "cod") {
  for (const key of keys) await who("post", "/cart/items").send({ productId: p[key]!.id, qty: 1 }).expect(201);
  const placed = (await who("post", "/orders").send({ address, paymentMethod }).expect(201)).body as { id: string };
  await prisma.cartItem.deleteMany({ where: { cart: { user: { email: { in: emails } } } } });
  return placed.id;
}
async function send(seller: Who, orderId: string, ...statuses: string[]) {
  const mine = (await seller("get", "/seller/orders").expect(200)).body.items.find((s: { orderId: string }) => s.orderId === orderId);
  for (const status of statuses) await seller("patch", `/seller/orders/${mine.id}`).send({ status }).expect(200);
}

describe("recently viewed", () => {
  const list = async (who: Who) => slugs((await who("get", "/me/recently-viewed").expect(200)).body);
  const view = (who: Who, key: string, extra: object = {}) => who("post", "/me/recently-viewed").send({ productId: p[key]!.id, ...extra });

  it("needs a signed-in customer", async () => {
    await request(app).get("/api/v1/me/recently-viewed").expect(401);
    await request(app).post("/api/v1/me/recently-viewed").send({ productId: p["a1"]!.id }).expect(401);
    await request(app).delete("/api/v1/me/recently-viewed").expect(401);
  });

  it("holds only what this customer opened, newest first, each product once", async () => {
    expect(await list(ann)).toEqual([]);
    for (const key of ["a1", "a2", "b1", "a1"]) await view(ann, key).expect(204);
    expect(await list(ann)).toEqual([p["a1"]!.slug, p["b1"]!.slug, p["a2"]!.slug]);
    expect(await list(ben)).toEqual([]);
  });

  it("takes the customer from the session, never from the request", async () => {
    await view(ann, "a3", { userId: benId }).expect(204);
    await ann("get", `/me/recently-viewed?userId=${benId}`).expect(200);
    expect(await list(ben)).toEqual([]);
    expect((await list(ann))[0]).toBe(p["a3"]!.slug);
  });

  it("refuses a product that does not exist or is not on sale, and drops one that stops being sold", async () => {
    await ann("post", "/me/recently-viewed").send({ productId: "00000000-0000-4000-8000-000000000000" }).expect(404);
    await ann("post", "/me/recently-viewed").send({ productId: "nonsense" }).expect(400);
    await setStatus("a4", "ARCHIVED");
    await view(ann, "a4").expect(404);
    await setStatus("a3", "ARCHIVED");
    expect(await list(ann)).not.toContain(p["a3"]!.slug);
    await setStatus("a3", "ACTIVE");
    await setStatus("a4", "ACTIVE");
  });

  it("records the same product opened several times at once as one entry", async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => view(ben, "b1")));
    expect(all.map((r) => r.status)).toEqual([204, 204, 204, 204, 204, 204]);
    expect(await list(ben)).toEqual([p["b1"]!.slug]);
  });

  it("keeps the newest 50 only", async () => {
    const extra = await prisma.product.findMany({ where: { status: "ACTIVE", id: { notIn: Object.values(p).map((x) => x.id) } }, select: { id: true }, take: 55 });
    await prisma.recentlyViewed.createMany({ data: extra.map((x, i) => ({ userId: benId, productId: x.id, viewedAt: new Date(Date.now() - (i + 10) * 60_000) })) });
    await view(ben, "a1").expect(204);
    expect(await prisma.recentlyViewed.count({ where: { userId: benId } })).toBe(50);
    expect((await list(ben)).slice(0, 2)).toEqual([p["a1"]!.slug, p["b1"]!.slug]);
  });

  it("clears one customer's list and leaves the other's alone", async () => {
    const before = await list(ann);
    expect(before.length).toBeGreaterThan(0);
    await ben("delete", "/me/recently-viewed").expect(204);
    expect(await list(ben)).toEqual([]);
    expect(await list(ann)).toEqual(before);
  });
});

describe("wishlist", () => {
  const ids = async (who: Who) => (await who("get", "/wishlist/ids").expect(200)).body.ids as string[];

  it("gives each customer their own saved ids, which match the full list", async () => {
    await request(app).get("/api/v1/wishlist/ids").expect(401);
    for (const key of ["a1", "b1"]) await ann("post", `/wishlist/${p[key]!.id}`).expect(201);
    expect((await ids(ann)).sort()).toEqual([p["a1"]!.id, p["b1"]!.id].sort());
    expect((await ann("get", "/wishlist").expect(200)).body.items.map((i: { id: string }) => i.id).sort()).toEqual((await ids(ann)).sort());
    expect(await ids(ben)).toEqual([]);
    expect((await ben("get", "/wishlist").expect(200)).body.items).toEqual([]);
  });

  it("saves a product once however many times it is asked at the same moment", async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => ben("post", `/wishlist/${p["a2"]!.id}`)));
    expect(all.map((r) => r.status)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(await ids(ben)).toEqual([p["a2"]!.id]);
  });

  it("one customer cannot remove another's saved product", async () => {
    await ben("delete", `/wishlist/${p["a1"]!.id}`).expect(204);
    expect(await ids(ann)).toContain(p["a1"]!.id);
  });

  it("keeps a product that stopped being sold but says it cannot be bought, and refuses to save a new one", async () => {
    await setStatus("b1", "ARCHIVED");
    const items = (await ann("get", "/wishlist").expect(200)).body.items as { id: string; availability: string }[];
    expect(items.find((i) => i.id === p["b1"]!.id)!.availability).toBe("UNAVAILABLE");
    expect(items.find((i) => i.id === p["a1"]!.id)!.availability).toBe("OK");
    await ben("post", `/wishlist/${p["b1"]!.id}`).expect(404);
    await setStatus("b1", "ACTIVE");
    await prisma.productVariant.updateMany({ where: { productId: p["b1"]!.id }, data: { stock: 0 } });
    const again = (await ann("get", "/wishlist").expect(200)).body.items as { id: string; availability: string }[];
    expect(again.find((i) => i.id === p["b1"]!.id)!.availability).toBe("OUT_OF_STOCK");
    await prisma.productVariant.updateMany({ where: { productId: p["b1"]!.id }, data: { stock: 50 } });
  });
});

describe("rewards", () => {
  it("are the promo credit staff recorded for this customer, and nothing else in the wallet", async () => {
    await prisma.walletTransaction.createMany({
      data: [
        { userId: annId, kind: "PROMO_CREDIT", amountMinor: 2500n, reason: "Welcome credit", actorId: annId, idempotencyKey: `hub-1-${stamp}` },
        { userId: annId, kind: "PROMO_DEBIT", amountMinor: 500n, reason: "Credit expired", actorId: annId, idempotencyKey: `hub-2-${stamp}` },
        { userId: annId, kind: "DEPOSIT", amountMinor: 9900n, reason: "Deposit", actorId: annId, idempotencyKey: `hub-3-${stamp}` },
      ],
    });
    const mine = (await ann("get", "/me/rewards").expect(200)).body as { promoMinor: number; items: { reason: string }[] };
    expect(mine.promoMinor).toBe(2000);
    expect(mine.items.map((i) => i.reason).sort()).toEqual(["Credit expired", "Welcome credit"]);
    expect((await ben("get", "/me/rewards").expect(200)).body).toEqual({ promoMinor: 0, items: [] });
    await request(app).get("/api/v1/me/rewards").expect(401);
    await prisma.walletTransaction.deleteMany({ where: { userId: annId } }); // the summary below starts from an empty wallet
  });
});

describe("orders by state", () => {
  const o: Record<string, string> = {};
  const view = async (who: Who, name: string) => ((await who("get", `/orders?view=${name}`).expect(200)).body.orders as { id: string }[]).map((x) => x.id);

  beforeAll(async () => {
    o["processing"] = await buy(ann, ["a1", "b1"]);
    o["shipped"] = await buy(ann, ["a2"]);
    await send(sellerA, o["shipped"]!, "SHIPPED");
    o["delivered"] = await buy(ann, ["a3", "b1"]);
    await send(sellerA, o["delivered"]!, "SHIPPED", "DELIVERED");
    await send(sellerB, o["delivered"]!, "SHIPPED", "DELIVERED");
    o["cancelled"] = await buy(ann, ["a4"]);
    await ann("post", `/orders/${o["cancelled"]}/cancel`).expect(200);
    // last, because starting another checkout replaces an unpaid order nobody has begun to pay
    o["unpaid"] = await buy(ann, ["a1"], "mtn");
    o["bens"] = await buy(ben, ["a1"]);
  });

  it("puts each order in the list its real payment and delivery state calls for", async () => {
    expect(await view(ann, "to_pay")).toEqual([o["unpaid"]]);
    expect(await view(ann, "processing")).toEqual([o["processing"]]);
    expect(await view(ann, "shipped")).toEqual([o["shipped"]]);
    expect(await view(ann, "delivered")).toEqual([o["delivered"]]);
    expect(await view(ann, "cancelled")).toEqual([o["cancelled"]]);
    expect(await view(ann, "all")).toEqual([o["unpaid"], o["cancelled"], o["delivered"], o["shipped"], o["processing"]]);
    expect((await ann("get", "/orders").expect(200)).body.orders).toHaveLength(5);
  });

  it("refuses a list it does not know", async () => {
    await ann("get", "/orders?view=everyone").expect(400);
  });

  it("never shows another customer's orders, by list, by id, by receipt or by page cursor", async () => {
    expect(await view(ben, "all")).toEqual([o["bens"]]);
    for (const path of [`/orders/${o["unpaid"]}`, `/orders/${o["unpaid"]}/receipt`]) await ben("get", path).expect(404);
    await ben("post", `/orders/${o["processing"]}/cancel`).expect(404);
    await ben("get", `/orders?cursor=${o["processing"]}`).expect(400);
    await request(app).get("/api/v1/orders?view=all").expect(401);
  });

  it("links each item to its product while the product is still sold", async () => {
    const first = async () => (await ann("get", `/orders/${o["shipped"]}`).expect(200)).body.items[0];
    expect(await first()).toMatchObject({ productId: p["a2"]!.id, slug: p["a2"]!.slug });
    await setStatus("a2", "ARCHIVED");
    expect(await first()).toMatchObject({ productId: p["a2"]!.id, slug: null, title: p["a2"]!.title });
    await setStatus("a2", "ACTIVE");
  });

  it("pages through a long history without skipping or repeating an order", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: { orders: { id: string }[]; nextCursor: string | null } = (await ann("get", `/orders?limit=2${cursor ? `&cursor=${cursor}` : ""}`).expect(200)).body;
      seen.push(...page.orders.map((x) => x.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(await view(ann, "all"));
  });

  it("counts them for the Account page, for this customer only", async () => {
    const summary = (await ann("get", "/me/account-summary").expect(200)).body;
    const nothing = { balanceMinor: 0, promoMinor: 0 };
    expect(summary).toEqual({ orders: { toPay: 1, processing: 1, shipped: 1, toReview: 2, returns: 0 }, wallet: nothing, vouchers: { ready: 0, open: expect.any(Number) }, shop: null });
    expect((await ben("get", "/me/account-summary").expect(200)).body).toEqual({ orders: { toPay: 0, processing: 1, shipped: 0, toReview: 0, returns: 0 }, wallet: nothing, vouchers: { ready: 0, open: expect.any(Number) }, shop: null });
    expect((await sellerA("get", "/me/account-summary").expect(200)).body.shop).toEqual({ name: `Hub A ${stamp}`, status: "APPROVED" });
    await request(app).get("/api/v1/me/account-summary").expect(401);
  });

  describe("reviews", () => {
    const mine = async (who: Who) => (await who("get", "/me/reviews").expect(200)).body as { pending: { productId: string }[]; written: { productId: string; rating: number; body: string }[] };

    it("lists only delivered items this customer has not reviewed", async () => {
      expect((await mine(ann)).pending.map((x) => x.productId).sort()).toEqual([p["a3"]!.id, p["b1"]!.id].sort());
      expect(await mine(ben)).toEqual({ pending: [], written: [] });
    });

    it("moves an item to written once reviewed, and takes one review however fast it is sent twice", async () => {
      const post = () => ann("post", "/reviews").send({ productId: p["a3"]!.id, rating: 4, body: "  Works well  " });
      const all = await Promise.all([post(), post(), post()]);
      expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      const after = await mine(ann);
      expect(after.pending.map((x) => x.productId)).toEqual([p["b1"]!.id]);
      expect(after.written).toMatchObject([{ productId: p["a3"]!.id, rating: 4, body: "Works well" }]);
    });

    it("refuses an empty review and one from somebody who has not received the product", async () => {
      await ann("post", "/reviews").send({ productId: p["b1"]!.id, rating: 5, body: "   " }).expect(400);
      expect((await ben("post", "/reviews").send({ productId: p["b1"]!.id, rating: 1, body: "Bad" }).expect(403)).body.error.code).toBe("NOT_PURCHASED");
    });
  });

  describe("returns", () => {
    const list = async (who: Who) => (await who("get", "/me/returns").expect(200)).body as { eligible: { orderId: string }[]; requests: { orderId: string; reference: string; conversationId: string; status: string }[]; refunds: { orderId: string; amount: { baseMinor: number } }[]; returned: { orderId: string; seller: string }[] };
    const ask = (who: Who, orderId: string, more: object = {}) => who("post", `/orders/${orderId}/return-request`).send({ reason: "DAMAGED", details: "The box arrived crushed.", ...more });

    it("offers a return only on this customer's delivered orders", async () => {
      expect((await list(ann)).eligible.map((x) => x.orderId)).toEqual([o["delivered"]]);
      expect(await list(ben)).toEqual({ eligible: [], requests: [], refunds: [], returned: [] });
      expect((await ask(ann, o["shipped"]!).expect(409)).body.error.code).toBe("NOT_DELIVERED");
      await ask(ben, o["delivered"]!).expect(404);
      await ask(ann, o["delivered"]!, { reason: "BECAUSE" }).expect(400);
      await request(app).post(`/api/v1/orders/${o["delivered"]}/return-request`).send({ reason: "DAMAGED", details: "x" }).expect(401);
    });

    it("opens one request with support, however fast it is sent twice, and changes no money and no order", async () => {
      const state = () => prisma.order.findUniqueOrThrow({ where: { id: o["delivered"]! }, include: { payment: true, shipments: { orderBy: { id: "asc" } }, refunds: true } });
      const before = await state();
      const all = await Promise.all([ask(ann, o["delivered"]!), ask(ann, o["delivered"]!), ask(ann, o["delivered"]!)]);
      expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(await state()).toEqual(before);
      const after = await list(ann);
      expect(after.eligible).toEqual([]);
      expect(after.requests).toMatchObject([{ orderId: o["delivered"], status: "WAITING_SUPPORT" }]);
      // staff find it in the inbox they already use, with the order attached
      const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id: after.requests[0]!.conversationId }, include: { messages: { orderBy: { createdAt: "asc" } } } });
      expect(ticket).toMatchObject({ userId: annId, orderId: o["delivered"], category: "REFUNDS" });
      expect(ticket.messages[0]!.body).toContain("The box arrived crushed.");
      expect((await ann("get", "/me/account-summary").expect(200)).body.orders.returns).toBe(1);
      expect((await list(ben)).requests).toEqual([]);
    });

    it("shows a returned parcel and a recorded refund, and only those", async () => {
      await prisma.payment.update({ where: { orderId: o["delivered"]! }, data: { status: "PAID", paidAt: new Date() } });
      await send(sellerA, o["delivered"]!, "RETURNED");
      let now = await list(ann);
      expect(now.returned).toMatchObject([{ orderId: o["delivered"], seller: `Hub A ${stamp}` }]);
      expect(now.refunds).toEqual([]); // the parcel is back, but nobody has recorded sending money
      await admin("post", `/admin/orders/${o["delivered"]}/refunds`).send({ amount: "10.00", reference: `HUB-${stamp}` }).expect((r) => expect([200, 201]).toContain(r.status));
      now = await list(ann);
      expect(now.refunds).toHaveLength(1);
      expect(Number(now.refunds[0]!.amount.baseMinor)).toBe(1000);
      expect((await list(ben)).refunds).toEqual([]);
    });
  });
});
