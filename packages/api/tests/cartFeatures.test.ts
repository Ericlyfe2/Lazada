import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { FAKE_AUTH_URL } from "../../../scripts/fake-neon-auth.mjs";
import { signUp } from "./signUp.js";

/**
 * Cart behaviour from section 19.1 of the brief. Everything is checked against the server's own
 * numbers: stock, availability and prices never come from the request.
 */
const app = createApp();
const stamp = Date.now();
const emails = { admin: `cart-admin-${stamp}@lazaada.test`, sellerA: `cart-sa-${stamp}@lazaada.test`, sellerB: `cart-sb-${stamp}@lazaada.test`, buyer: `cart-buyer-${stamp}@lazaada.test`, other: `cart-other-${stamp}@lazaada.test` };
type Verb = "get" | "post" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let sellerA: ReturnType<typeof as>;
let sellerB: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let other: ReturnType<typeof as>;
let tokens: string[] = [];
let shopA = "";
let shopB = "";
let pA1 = "";
let pA2 = "";
let pB1 = "";
let variantsOfA1: string[] = [];

beforeAll(async () => {
  tokens = await Promise.all(Object.values(emails).map(signUp));
  [admin, sellerA, sellerB, buyer, other] = tokens.map(as) as [typeof admin, typeof admin, typeof admin, typeof admin, typeof admin];
  for (const who of [admin, sellerA, sellerB, buyer, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const categoryId = (await prisma.category.findFirstOrThrow()).id;
  const apply = (who: typeof admin, name: string) => who("post", "/seller/apply").send({ contactName: "Owner", phone: "(555) 234-5678", description: "Goods", name, city: "Accra" }).expect(201);
  shopA = (await apply(sellerA, `Cart A ${stamp}`)).body.shop.id;
  shopB = (await apply(sellerB, `Cart B ${stamp}`)).body.shop.id;
  for (const id of [shopA, shopB]) await admin("patch", `/admin/sellers/${id}`).send({ status: "APPROVED" }).expect(200);
  pA1 = (await sellerA("post", "/seller/products").send({ title: `Cart A1 ${stamp}`, categoryId, price: "10.00", stock: 6 }).expect(201)).body.id;
  pA2 = (await sellerA("post", "/seller/products").send({ title: `Cart A2 ${stamp}`, categoryId, price: "20.00", stock: 30 }).expect(201)).body.id;
  pB1 = (await sellerB("post", "/seller/products").send({ title: `Cart B1 ${stamp}`, categoryId, price: "30.00", stock: 30 }).expect(201)).body.id;
  // a second option on A1, priced 5.00 higher
  const first = await prisma.productVariant.findFirstOrThrow({ where: { productId: pA1 } });
  const second = await prisma.productVariant.create({ data: { productId: pA1, name: "Large", sku: `${first.sku}-L-${stamp}`, priceDeltaMinor: 500n, stock: 4 } });
  variantsOfA1 = [first.id, second.id];
});

afterAll(async () => {
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(emails) } }, select: { id: true } });
  await prisma.order.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId: { in: [shopA, shopB] } } } } });
  await prisma.cart.deleteMany({ where: { OR: [{ userId: { in: users.map((u) => u.id) } }, { items: { none: {} }, userId: null, sessionId: { not: null }, updatedAt: undefined as never }] } }).catch(() => undefined);
  await prisma.product.deleteMany({ where: { sellerId: { in: [shopA, shopB] } } });
  await prisma.seller.deleteMany({ where: { id: { in: [shopA, shopB] } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: users.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { email: { in: Object.values(emails) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const lines = (body: { groups: { items: { id: string; productId: string; variantId: string; qty: number; availability: string; stock: number }[] }[] }) => body.groups.flatMap((g) => g.items);

describe("adding to the cart", () => {
  it("adds a product, and adding it again raises one line instead of making a duplicate", async () => {
    const first = await buyer("post", "/cart/items").send({ productId: pA2, qty: 1 }).expect(201);
    expect(lines(first.body)).toHaveLength(1);
    const again = await buyer("post", "/cart/items").send({ productId: pA2, qty: 2 }).expect(201);
    expect(lines(again.body)).toHaveLength(1);
    expect(lines(again.body)[0]).toMatchObject({ qty: 3, availability: "OK", stock: 30 });
    expect(again.body.itemCount).toBe(3);
    expect(again.body.subtotal.minor ?? again.body.subtotal.formatted).toBeDefined();
  });

  it("groups lines by the shop that owns them and keeps different variants apart", async () => {
    await buyer("post", "/cart/items").send({ variantId: variantsOfA1[0], qty: 1 }).expect(201);
    await buyer("post", "/cart/items").send({ variantId: variantsOfA1[1], qty: 1 }).expect(201);
    const cart = await buyer("post", "/cart/items").send({ productId: pB1, qty: 1 }).expect(201);
    expect(cart.body.groups).toHaveLength(2);
    const a = cart.body.groups.find((g: { seller: { id: string } }) => g.seller.id === shopA);
    expect(a.items.map((i: { productId: string }) => i.productId).sort()).toEqual([pA1, pA1, pA2].sort());
    const a1 = a.items.filter((i: { productId: string }) => i.productId === pA1);
    expect(a1.map((i: { variantName: string }) => i.variantName).sort()).toEqual(["Default", "Large"].sort());
    // each line lists its sibling options so the shopper can switch
    expect(a1[0].variants.map((v: { id: string }) => v.id).sort()).toEqual([...variantsOfA1].sort());
  });

  it("refuses more than the stock on hand, an out-of-stock product and an unknown product", async () => {
    const over = await buyer("post", "/cart/items").send({ productId: pA2, qty: 40 }).expect(409);
    expect(over.body.error.code).toBe("INSUFFICIENT_STOCK");
    await prisma.productVariant.updateMany({ where: { productId: pB1 }, data: { stock: 0 } });
    const gone = await other("post", "/cart/items").send({ productId: pB1, qty: 1 }).expect(409);
    expect(gone.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect(gone.body.error.message).toMatch(/out of stock/i);
    await prisma.productVariant.updateMany({ where: { productId: pB1 }, data: { stock: 30 } });
    await other("post", "/cart/items").send({ productId: "00000000-0000-4000-8000-000000000000", qty: 1 }).expect(404);
    await other("post", "/cart/items").send({ qty: 1 }).expect(400);
  });

  it("never trusts a price or stock sent by the browser", async () => {
    const res = await other("post", "/cart/items").send({ productId: pA2, qty: 1, unitPriceMinor: "1", price: "0.01", stock: 999, total: "0.01" }).expect(201);
    expect(res.body.subtotal.formatted).toMatch(/20\.00/);
    expect(lines(res.body)[0]?.stock).toBe(30);
  });
});

describe("changing the cart", () => {
  it("increases, decreases and removes lines, and the totals follow", async () => {
    const cart = (await buyer("get", "/cart").expect(200)).body;
    const a2 = lines(cart).find((l) => l.productId === pA2)!;
    const up = await buyer("patch", `/cart/items/${a2.id}`).send({ qty: 5 }).expect(200);
    expect(lines(up.body).find((l) => l.id === a2.id)?.qty).toBe(5);
    const down = await buyer("patch", `/cart/items/${a2.id}`).send({ qty: 2 }).expect(200);
    expect(lines(down.body).find((l) => l.id === a2.id)?.qty).toBe(2);
    await buyer("patch", `/cart/items/${a2.id}`).send({ qty: 0 }).expect(400);
    await buyer("patch", `/cart/items/${a2.id}`).send({ qty: 99 }).expect(409);
    const removed = await buyer("delete", `/cart/items/${a2.id}`).expect(200);
    expect(lines(removed.body).some((l) => l.id === a2.id)).toBe(false);
  });

  it("cannot touch another shopper's line", async () => {
    const mine = lines((await buyer("get", "/cart").expect(200)).body)[0]!;
    await other("patch", `/cart/items/${mine.id}`).send({ qty: 3 }).expect(404);
    await other("delete", `/cart/items/${mine.id}`).expect(200); // a no-op for them
    expect(lines((await buyer("get", "/cart").expect(200)).body).some((l) => l.id === mine.id)).toBe(true);
  });

  it("switches a line to another variant at that variant's price, and merges if it is already there", async () => {
    await buyer("delete", "/cart").expect(200);
    const added = await buyer("post", "/cart/items").send({ variantId: variantsOfA1[0], qty: 2 }).expect(201);
    const line = lines(added.body)[0]!;
    expect(added.body.subtotal.formatted).toMatch(/20\.00/);
    const switched = await buyer("patch", `/cart/items/${line.id}`).send({ variantId: variantsOfA1[1] }).expect(200);
    expect(lines(switched.body)).toHaveLength(1);
    expect(lines(switched.body)[0]).toMatchObject({ variantId: variantsOfA1[1], qty: 2 });
    expect(switched.body.subtotal.formatted).toMatch(/30\.00/); // 2 x (10.00 + 5.00)
    // put one of the original back, then switch it onto the existing line: they merge
    await buyer("post", "/cart/items").send({ variantId: variantsOfA1[0], qty: 1 }).expect(201);
    const merged = await buyer("get", "/cart").expect(200);
    const original = lines(merged.body).find((l) => l.variantId === variantsOfA1[0])!;
    const result = await buyer("patch", `/cart/items/${original.id}`).send({ variantId: variantsOfA1[1] }).expect(200);
    expect(lines(result.body)).toHaveLength(1);
    expect(lines(result.body)[0]?.qty).toBe(3);
  });

  it("will not switch to a variant of another product, or beyond that variant's stock", async () => {
    const other1 = await prisma.productVariant.findFirstOrThrow({ where: { productId: pB1 } });
    const line = lines((await buyer("get", "/cart").expect(200)).body)[0]!;
    await buyer("patch", `/cart/items/${line.id}`).send({ variantId: other1.id }).expect(404);
    await prisma.productVariant.update({ where: { id: variantsOfA1[0]! }, data: { stock: 1 } });
    const refused = await buyer("patch", `/cart/items/${line.id}`).send({ variantId: variantsOfA1[0] }).expect(409);
    expect(refused.body.error.code).toBe("INSUFFICIENT_STOCK");
    await prisma.productVariant.update({ where: { id: variantsOfA1[0]! }, data: { stock: 6 } });
  });

  it("empties the whole cart in one call", async () => {
    await buyer("post", "/cart/items").send({ productId: pA2, qty: 1 }).expect(201);
    const cleared = await buyer("delete", "/cart").expect(200);
    expect(cleared.body.groups).toEqual([]);
    expect(cleared.body.itemCount).toBe(0);
  });
});

describe("what changed while the item sat in the cart", () => {
  it("flags a line when stock runs low, runs out, drops below the quantity, or the product leaves sale", async () => {
    await buyer("delete", "/cart").expect(200);
    const cart = (await buyer("post", "/cart/items").send({ productId: pA2, qty: 3 }).expect(201)).body;
    const id = lines(cart)[0]!.id;
    const check = async (stock: number, status: "ACTIVE" | "ARCHIVED", expected: string, blocked: number) => {
      await prisma.productVariant.updateMany({ where: { productId: pA2 }, data: { stock } });
      await prisma.product.update({ where: { id: pA2 }, data: { status } });
      const body = (await buyer("get", "/cart").expect(200)).body;
      expect(lines(body).find((l) => l.id === id)?.availability).toBe(expected);
      expect(body.blockedCount).toBe(blocked);
    };
    await check(30, "ACTIVE", "OK", 0);
    await check(4, "ACTIVE", "LOW", 0); // still buyable: 4 left, 3 wanted
    await check(2, "ACTIVE", "INSUFFICIENT", 1); // 3 wanted, 2 left
    await check(0, "ACTIVE", "OUT_OF_STOCK", 1);
    await check(30, "ARCHIVED", "UNAVAILABLE", 1);
    await prisma.product.update({ where: { id: pA2 }, data: { status: "ACTIVE" } });
  });

  it("refuses to check out while a line is blocked, then allows it once it is removed", async () => {
    const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
    await prisma.productVariant.updateMany({ where: { productId: pA2 }, data: { stock: 0 } });
    const refused = await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod" }).expect(409);
    expect(["INSUFFICIENT_STOCK", "PRODUCT_UNAVAILABLE"]).toContain(refused.body.error.code);
    expect(await prisma.order.count({ where: { user: { email: emails.buyer } } })).toBe(0);
    await buyer("delete", "/cart").expect(200);
    await buyer("post", "/cart/items").send({ productId: pB1, qty: 1 }).expect(201);
    await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "cod" }).expect(201);
    await prisma.productVariant.updateMany({ where: { productId: pA2 }, data: { stock: 30 } });
  });

  it("shows today's price when the seller changes it before checkout", async () => {
    await buyer("post", "/cart/items").send({ productId: pA2, qty: 1 }).expect(201);
    await prisma.product.update({ where: { id: pA2 }, data: { priceMinor: 2500n } });
    const cart = (await buyer("get", "/cart").expect(200)).body;
    expect(cart.subtotal.formatted).toMatch(/25\.00/);
    await prisma.product.update({ where: { id: pA2 }, data: { priceMinor: 2000n } });
  });
});

describe("the cart survives sign-in and logout", () => {
  it("keeps a guest cart across requests, then merges it into the account at sign-in without duplicates", async () => {
    const guest = request.agent(app);
    await guest.post("/api/v1/cart/items").send({ productId: pA2, qty: 2 }).expect(201);
    const seen = await guest.get("/api/v1/cart").expect(200); // "refresh" with the same cookie
    expect(lines(seen.body)[0]?.qty).toBe(2);

    // the account already holds one of the same product
    await other("delete", "/cart").expect(200);
    await other("post", "/cart/items").send({ productId: pA2, qty: 1 }).expect(201);
    await guest.post("/api/v1/auth/session").set("Authorization", `Bearer ${tokens[4]}`).expect(200);

    const merged = (await other("get", "/cart").expect(200)).body;
    expect(lines(merged)).toHaveLength(1);
    expect(lines(merged)[0]?.qty).toBe(3);
    // the guest cart is gone, so the cookie now yields an empty cart
    expect(lines((await guest.get("/api/v1/cart").expect(200)).body)).toHaveLength(0);
  });

  it("never merges past stock", async () => {
    await prisma.productVariant.updateMany({ where: { productId: pA2 }, data: { stock: 4 } });
    const guest = request.agent(app);
    await guest.post("/api/v1/cart/items").send({ productId: pA2, qty: 3 }).expect(201);
    await other("delete", "/cart").expect(200);
    await other("post", "/cart/items").send({ productId: pA2, qty: 3 }).expect(201);
    await guest.post("/api/v1/auth/session").set("Authorization", `Bearer ${tokens[4]}`).expect(200);
    expect(lines((await other("get", "/cart").expect(200)).body)[0]?.qty).toBe(4);
    await prisma.productVariant.updateMany({ where: { productId: pA2 }, data: { stock: 30 } });
  });

  it("restores the saved cart for the same account on a new session", async () => {
    const before = lines((await other("get", "/cart").expect(200)).body);
    // sign in again (a new session) as the same account
    const login = await fetch(`${FAKE_AUTH_URL}/sign-in/email`, { method: "POST", body: JSON.stringify({ email: emails.other, password: "Test12345!" }) });
    const cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    const { token } = (await (await fetch(`${FAKE_AUTH_URL}/token`, { headers: { cookie } })).json()) as { token: string };
    const again = as(token);
    const after = lines((await again("get", "/cart").expect(200)).body);
    expect(after.map((l) => [l.variantId, l.qty])).toEqual(before.map((l) => [l.variantId, l.qty]));
  });
});
