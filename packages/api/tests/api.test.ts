import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { convertCart, parseScaledRate } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { clearRateCache, recordRate } from "../src/modules/currency/service.js";
import { signUp } from "./signUp.js";

const app = createApp();
const email = `test-${Date.now()}@lazaada.test`;
const legacy = `legacy-${Date.now()}@open.test`;

async function cleanup() {
  await prisma.fxRate.deleteMany({ where: { source: "test" } });
  await clearRateCache("USD");
  await clearRateCache("GBP");
}

beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.order.deleteMany({ where: { user: { email } } });
  await prisma.user.deleteMany({ where: { email: { in: [email, legacy] } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("currency on /products", () => {
  it("prices are US dollars: formatted with $, stored in USD", async () => {
    const res = await request(app).get("/api/v1/products?limit=10").expect(200);
    expect(res.headers["x-currency-applied"]).toBe("USD");
    expect(res.body.items.length).toBe(10);
    for (const item of res.body.items) {
      expect(item.price.displayCurrency).toBe("USD");
      expect(item.price.baseCurrency).toBe("USD");
      expect(item.price.formatted).toMatch(/^\$[0-9,]+\.\d{2}$/);
      expect(item.price.displayMinor).toBe(item.price.baseMinor);
      expect(item.price.rate).toBe("1.0");
    }
  });
  it("a request for pounds, which are no longer shown, is answered in dollars, never an error", async () => {
    for (const cur of ["GBP", "gbp", "usd"]) {
      const res = await request(app).get("/api/v1/products?limit=3").set("X-Currency", cur).expect(200);
      expect(res.headers["x-currency-applied"]).toBe("USD");
      expect(res.body.items[0].price.formatted.startsWith("$")).toBe(true);
    }
    const viaQuery = await request(app).get("/api/v1/products?limit=3&currency=GBP").expect(200);
    expect(viaQuery.headers["x-currency-applied"]).toBe("USD");
  });
  it("offers US dollars and Ghana cedis, over a dollar base", async () => {
    const list = await request(app).get("/api/v1/currencies").expect(200);
    expect(list.body.base).toBe("USD");
    expect(list.body.currencies.map((c: { code: string }) => c.code)).toEqual(["USD", "GHS"]);
    const fx = await request(app).get("/api/v1/fx/rates").expect(200);
    expect(Object.keys(fx.body.rates)).toEqual(["USD", "GHS"]);
  });
  it("a shopper cannot pick another display currency", async () => {
    const t = await signUp(`pref-${Date.now()}@lazaada.test`);
    await request(app).post("/api/v1/auth/session").set("Authorization", `Bearer ${t}`).expect(200);
    await request(app).patch("/api/v1/me/preferences").set("Authorization", `Bearer ${t}`).send({ displayCurrency: "GBP" }).expect(400);
    await request(app).patch("/api/v1/me/preferences").set("Authorization", `Bearer ${t}`).send({ displayCurrency: "USD" }).expect(200);
  });
  it("rejects unsupported currencies with a stable code", async () => {
    const res = await request(app).get("/api/v1/products").set("X-Currency", "EUR").expect(400);
    expect(res.body.error.code).toBe("CURRENCY_UNSUPPORTED");
  });
  it("paginates by cursor without repeats", async () => {
    const a = await request(app).get("/api/v1/products?limit=20").expect(200);
    const b = await request(app).get(`/api/v1/products?limit=20&cursor=${a.body.nextCursor}`).expect(200);
    const ids = new Set([...a.body.items, ...b.body.items].map((i: { id: string }) => i.id));
    expect(ids.size).toBe(40);
  });
  it("searches by keyword", async () => {
    const res = await request(app).get("/api/v1/products?q=sketchbook").expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const i of res.body.items) expect(i.title.toLowerCase()).toContain("sketchbook");
  });
  it("serves home and mall payloads", async () => {
    const home = await request(app).get("/api/v1/home").set("X-Currency", "USD").expect(200);
    expect(home.body.flashSale.items.length).toBe(3);
    expect(new Date(home.body.flashSale.endsAt).getTime()).toBeGreaterThan(Date.now());
    const mall = await request(app).get("/api/v1/mall").expect(200);
    expect(mall.body.brands.length).toBeGreaterThan(0);
    expect(mall.body.tabs).toHaveLength(4);
  });
});

describe("auth, cart and frozen order rate", () => {
  let token = "";

  it("accepts a Neon Auth token and creates the shop account once", async () => {
    token = await signUp(email);
    const first = await request(app).post("/api/v1/auth/session").set("Authorization", `Bearer ${token}`).expect(200);
    expect(first.body).toMatchObject({ email, displayCurrency: "USD", isAdmin: false });
    const again = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200);
    expect(again.body.id).toBe(first.body.id);
  });

  it("remembers the last sign-in time", async () => {
    const row = await prisma.user.findUnique({ where: { email }, select: { lastLoginAt: true } });
    expect(row?.lastLoginAt).toBeInstanceOf(Date);
  });

  it("saves the shop profile fields and returns them from /me", async () => {
    const saved = await request(app)
      .patch("/api/v1/auth/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "  Ama  ", lastName: "Mensah", phone: "(555) 234-5678" })
      .expect(200);
    expect(saved.body).toMatchObject({ firstName: "Ama", lastName: "Mensah", phone: "+15552345678" });

    const me = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200);
    expect(me.body).toMatchObject({ firstName: "Ama", lastName: "Mensah", phone: "+15552345678" });
  });

  it("rejects an empty or malformed profile without changing the saved one", async () => {
    await request(app)
      .patch("/api/v1/auth/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "", lastName: "Mensah", phone: "" })
      .expect(400);
    await request(app)
      .patch("/api/v1/auth/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({ firstName: "Ama", lastName: "Mensah", phone: "not-a-phone" })
      .expect(400);
    const me = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200);
    expect(me.body.firstName).toBe("Ama");
  });

  it("requires a token for profile changes", async () => {
    await request(app).patch("/api/v1/auth/profile").send({ firstName: "A", lastName: "B" }).expect(401);
  });

  it("rejects a forged token", async () => {    const [head, , signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "someone", email })).toString("base64url");
    await request(app).get("/api/v1/me").set("Authorization", `Bearer ${head}.${forged}.${signature}`).expect(401);
  });

  it("gives an unverified address a shop account, since verification is switched off", async () => {
    const fresh = `fresh-${Date.now()}@open.test`;
    await request(app).get("/api/v1/me").set("Authorization", `Bearer ${await signUp(fresh)}`).expect(200);
  });

  it("does not hand an older account to an unverified sign-up with the same email", async () => {
    await prisma.user.create({ data: { email: legacy, isAdmin: true, adminRole: "SUPER_ADMIN" } });
    const res = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${await signUp(legacy)}`).expect(409);
    expect(res.body.error.code).toBe("ACCOUNT_LINK_REQUIRED");
  });

  it("cart lines sum to the converted subtotal in every currency", async () => {
    const products = await request(app).get("/api/v1/products?limit=3").expect(200);
    for (const p of products.body.items) {
      await request(app).post("/api/v1/cart/items").set("Authorization", `Bearer ${token}`).send({ productId: p.id, qty: 1 }).expect(201); // one unit: browser tests use up stock of the same demo products
    }
    for (const cur of ["USD", "GBP", "GHS"]) { // the older codes are answered in dollars
      const cart = await request(app).get("/api/v1/cart").set("Authorization", `Bearer ${token}`).set("X-Currency", cur).expect(200);
      const lines = cart.body.groups.flatMap((g: { items: { lineTotal: { displayMinor: number } }[] }) => g.items);
      const sum = lines.reduce((a: number, l: { lineTotal: { displayMinor: number } }) => a + l.lineTotal.displayMinor, 0);
      expect(sum).toBe(cart.body.subtotal.displayMinor);
    }
  });

  it("an order is placed and shown in US dollars, and later FX moves change nothing", async () => {
    const placed = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ address: { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" } })
      .expect(201);
    expect(placed.body.frozenRate).toBe("1.0");
    expect(placed.body.displayCurrency).toBe("USD");
    expect(placed.body.total.formatted.startsWith("$")).toBe(true);
    expect(placed.body.settlementNote).toBe(`Total ${placed.body.total.formatted}, charged in US dollars.`);
    expect(placed.body.subtotal.displayMinor + placed.body.shipping.displayMinor + placed.body.tax.displayMinor).toBe(placed.body.total.displayMinor);
    const before = placed.body.total.formatted as string;

    await recordRate("GBP", parseScaledRate("0.9500"), "test", new Date(Date.now() + 120_000));
    const again = await request(app).get(`/api/v1/orders/${placed.body.id}`).set("Authorization", `Bearer ${token}`).expect(200);
    expect(again.body.total.formatted).toBe(before);
    const itemSum = again.body.items.reduce((a: number, i: { lineTotal: { displayMinor: number } }) => a + i.lineTotal.displayMinor, 0);
    expect(itemSum).toBe(again.body.subtotal.displayMinor);
  });

  it("an older order that was frozen in pounds still shows at its own frozen rate, whatever the rate is today", async () => {
    const placed = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ address: { name: "Ama", phone: "(555) 234-5678", line1: "2 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" } });
    // nothing left in the cart: order from a fresh item
    let id = placed.body.id as string | undefined;
    if (placed.status !== 201) {
      const p = (await request(app).get("/api/v1/products?limit=1").expect(200)).body.items[0];
      await request(app).post("/api/v1/cart/items").set("Authorization", `Bearer ${token}`).send({ productId: p.id, qty: 1 }).expect(201);
      id = (await request(app).post("/api/v1/orders").set("Authorization", `Bearer ${token}`).send({ address: { name: "Ama", phone: "(555) 234-5678", line1: "2 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" } }).expect(201)).body.id as string;
    }
    const row = await prisma.order.findUniqueOrThrow({ where: { id: id! }, include: { items: true } });
    const rate = 79_000_000n;
    const shown = convertCart([...row.items.map((i) => i.unitPriceMinor * BigInt(i.qty)), row.shippingMinor, row.taxMinor], rate).total;
    await prisma.order.update({ where: { id: row.id }, data: { displayCurrency: "GBP", fxRateScaled: rate, displayTotalMinor: shown } });
    await recordRate("GBP", parseScaledRate("0.9500"), "test", new Date(Date.now() + 240_000));
    const view = await request(app).get(`/api/v1/orders/${row.id}`).set("Authorization", `Bearer ${token}`).expect(200);
    expect(view.body.frozenRate).toBe("0.79");
    expect(view.body.total.formatted.startsWith("£")).toBe(true);
    expect(view.body.total.displayMinor).toBe(Number(shown));
    expect(view.body.charged.formatted.startsWith("$")).toBe(true);
    expect(view.body.settlementNote).toContain("Charged as $");
  });
});
