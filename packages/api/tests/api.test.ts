import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseScaledRate } from "@lazaada/shared";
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
  it("GBP: formatted strings start with £ and displayCurrency is GBP", async () => {
    const res = await request(app).get("/api/v1/products?limit=10").set("X-Currency", "GBP").expect(200);
    expect(res.headers["x-currency-applied"]).toBe("GBP");
    expect(res.body.items.length).toBe(10);
    for (const item of res.body.items) {
      expect(item.price.displayCurrency).toBe("GBP");
      expect(item.price.formatted.startsWith("£")).toBe(true);
      expect(item.price.baseCurrency).toBe("GHS");
    }
  });
  it("defaults to GHS and formats GH₵", async () => {
    const res = await request(app).get("/api/v1/products?limit=3").expect(200);
    expect(res.body.items[0].price.formatted.startsWith("GH₵")).toBe(true);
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
    expect(first.body).toMatchObject({ email, displayCurrency: "GHS", isAdmin: false });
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
      .send({ firstName: "  Ama  ", lastName: "Mensah", phone: "024 000 0000" })
      .expect(200);
    expect(saved.body).toMatchObject({ firstName: "Ama", lastName: "Mensah", phone: "024 000 0000" });

    const me = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200);
    expect(me.body).toMatchObject({ firstName: "Ama", lastName: "Mensah", phone: "024 000 0000" });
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

  it("creates no account for an unverified address, so Facebook cannot later join it", async () => {
    const squatted = `squat-${Date.now()}@open.test`;
    const res = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${await signUp(squatted)}`).expect(403);
    expect(res.body.error.code).toBe("EMAIL_NOT_VERIFIED");
    expect(await prisma.user.count({ where: { email: squatted } })).toBe(0);
  });

  it("does not hand an older account to an unverified sign-up with the same email", async () => {
    await prisma.user.create({ data: { email: legacy, isAdmin: true } });
    const res = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${await signUp(legacy)}`).expect(409);
    expect(res.body.error.code).toBe("ACCOUNT_LINK_REQUIRED");
  });

  it("cart lines sum to the converted subtotal in every currency", async () => {
    const products = await request(app).get("/api/v1/products?limit=3").expect(200);
    for (const p of products.body.items) {
      await request(app).post("/api/v1/cart/items").set("Authorization", `Bearer ${token}`).send({ productId: p.id, qty: 3 }).expect(201);
    }
    for (const cur of ["GHS", "USD", "GBP"]) {
      const cart = await request(app).get("/api/v1/cart").set("Authorization", `Bearer ${token}`).set("X-Currency", cur).expect(200);
      const lines = cart.body.groups.flatMap((g: { items: { lineTotal: { displayMinor: number } }[] }) => g.items);
      const sum = lines.reduce((a: number, l: { lineTotal: { displayMinor: number } }) => a + l.lineTotal.displayMinor, 0);
      expect(sum).toBe(cart.body.subtotal.displayMinor);
    }
  });

  it("an order keeps the rate it was placed at after the rate changes", async () => {
    await recordRate("USD", parseScaledRate("0.0800"), "test", new Date(Date.now() + 60_000));
    const placed = await request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${token}`)
      .set("X-Currency", "USD")
      .send({ address: { name: "Ama", phone: "0240000000", line1: "1 Ring Rd", city: "Accra", region: "Greater Accra" } })
      .expect(201);
    expect(placed.body.frozenRate).toBe("0.08");
    expect(placed.body.displayCurrency).toBe("USD");
    expect(placed.body.settlementNote).toContain("GH₵");
    const before = placed.body.total.formatted as string;

    await recordRate("USD", parseScaledRate("0.0950"), "test", new Date(Date.now() + 120_000));
    const live = await request(app).get("/api/v1/products?limit=1").set("X-Currency", "USD").expect(200);
    expect(live.body.items[0].price.rate).toBe("0.095");

    const again = await request(app).get(`/api/v1/orders/${placed.body.id}`).set("Authorization", `Bearer ${token}`).set("X-Currency", "USD").expect(200);
    expect(again.body.frozenRate).toBe("0.08");
    expect(again.body.total.formatted).toBe(before);
    expect(again.body.total.baseMinor).toBe(placed.body.total.baseMinor);
    const itemSum = again.body.items.reduce((a: number, i: { lineTotal: { displayMinor: number } }) => a + i.lineTotal.displayMinor, 0);
    expect(itemSum).toBe(again.body.subtotal.displayMinor);
    expect(again.body.subtotal.displayMinor + again.body.shipping.displayMinor).toBe(again.body.total.displayMinor);
  });
});
