import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const adminEmail = `cache-admin-${stamp}@lazaada.test`;
let token = "";
const unique = () => 100 + Math.floor(Math.random() * 3_000); // minPrice busts the cache key

beforeAll(async () => {
  token = await signUp(adminEmail);
  await request(app).get("/api/v1/me").set("Authorization", `Bearer ${token}`).expect(200); // creates the account
  await prisma.user.update({ where: { email: adminEmail }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: adminEmail } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("feed cache", () => {
  it("misses, then hits, with identical bodies", async () => {
    const url = `/api/v1/products?limit=5&minPrice=${unique()}`;
    const a = await request(app).get(url).expect(200);
    const b = await request(app).get(url).expect(200);
    expect(a.headers["x-cache"]).toBe("MISS");
    expect(b.headers["x-cache"]).toBe("HIT");
    const shape = (r: { body: { items: { id: string; price: { displayMinor: number; formatted: string } }[]; nextCursor: string | null } }) =>
      ({ ids: r.body.items.map((i) => i.id), prices: r.body.items.map((i) => i.price.formatted), next: r.body.nextCursor });
    expect(shape(b)).toEqual(shape(a));
  });

  it("one cached entry serves every currency, converted from the same dollar price", async () => {
    const url = `/api/v1/products?limit=5&minPrice=${unique()}`;
    const first = await request(app).get(url).expect(200);
    const ghs = await request(app).get(url).set("X-Currency", "GHS").expect(200);
    const gbp = await request(app).get(url).set("X-Currency", "GBP").expect(200);
    const usd = await request(app).get(url).set("X-Currency", "USD").expect(200);
    expect(first.headers["x-cache"]).toBe("MISS");
    expect(ghs.headers["x-cache"]).toBe("HIT");
    expect(ghs.body.items[0].price).toMatchObject({ displayCurrency: "GHS", baseMinor: first.body.items[0].price.baseMinor });
    for (const r of [gbp, usd]) {
      expect(r.headers["x-cache"]).toBe("HIT");
      expect(r.body.items[0].price.formatted.startsWith("$")).toBe(true);
      expect(r.body.items[0].price.displayCurrency).toBe("USD");
      expect(r.body.items[0].price.displayMinor).toBe(first.body.items[0].price.displayMinor);
    }
  });

  it("an admin price edit invalidates the cache immediately", async () => {
    const url = `/api/v1/products?limit=1&sort=price_asc&minPrice=${unique() % 500}`;
    const first = await request(app).get(url).expect(200);
    await request(app).get(url).expect(200); // warm
    const item = first.body.items[0];
    const before = await prisma.product.findUniqueOrThrow({ where: { id: item.id } });
    try {
      await request(app).patch(`/api/v1/admin/products/${item.id}`).set("Authorization", `Bearer ${token}`).send({ price: "4321.00" }).expect(200);
      const after = await request(app).get(url).expect(200);
      expect(after.headers["x-cache"]).toBe("MISS");
      expect(after.body.items.find((i: { id: string }) => i.id === item.id)?.price.baseMinor ?? 432100).not.toBe(item.price.baseMinor);
      const detail = await request(app).get(`/api/v1/products/${item.slug}`).expect(200);
      expect(detail.body.price.baseMinor).toBe(432100);
    } finally {
      await prisma.product.update({ where: { id: item.id }, data: { priceMinor: before.priceMinor } });
      await request(app).get("/api/v1/products?limit=1").expect(200); // keep cache sane
      const { bumpFeedVersion } = await import("../src/db/redis.js");
      await bumpFeedVersion();
    }
  });

  it("serves thumbnails sized for cards, and gzips JSON", async () => {
    const res = await request(app).get("/api/v1/products?limit=20").set("Accept-Encoding", "gzip").expect(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    for (const i of res.body.items) expect(i.imageUrl).toMatch(/\/demo\/card\/[^/]+\.jpg$/);
    const detail = await request(app).get(`/api/v1/products/${res.body.items[0].slug}`).expect(200);
    expect(detail.body.images[0]).toMatch(/\/demo\/[^/]+\.jpg$/); // the product page gets the full-size photo
  });
});
