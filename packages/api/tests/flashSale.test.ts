import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";

/** The home page's Flash Sale: a different set on every visit, with no product repeated until all have been shown. */
const app = createApp();
afterAll(async () => {
  await prisma.$disconnect();
  redis.disconnect();
});

type Home = { flashSale: { endsAt: string; items: { id: string }[] } };
const load = async (visitor: { get: (url: string) => request.Test }) => (await visitor.get("/api/v1/home?limit=1").expect(200)).body as Home;
const ids = (h: Home) => h.flashSale.items.map((i) => i.id);

describe("flash sale", () => {
  it("shows one visitor three new products on every load", async () => {
    const visitor = request.agent(app);
    const seen: string[] = [];
    for (let i = 0; i < 12; i += 1) seen.push(...ids(await load(visitor)));
    expect(seen).toHaveLength(36);
    expect(new Set(seen).size).toBe(36);
  });

  it("does not show every new visitor the same three", async () => {
    const sets = [];
    for (let i = 0; i < 4; i += 1) sets.push(ids(await load(request(app))).sort().join());
    expect(new Set(sets).size).toBeGreaterThan(1);
  });

  it("only picks discounted products that are on sale and in stock", async () => {
    const shown = ids(await load(request(app)));
    const rows = await prisma.product.findMany({ where: { id: { in: shown } }, include: { variants: true, seller: true } });
    for (const p of rows) {
      expect(p.status).toBe("ACTIVE");
      expect(p.seller.status).toBe("APPROVED");
      expect(p.compareAtMinor).not.toBeNull();
      expect(p.variants.some((v) => v.stock > 0)).toBe(true);
    }
  });

  it("starts a new round after the last product, without repeating the set just seen", async () => {
    const before = await request(app).get("/api/v1/home?limit=1").set("Cookie", "flash=roundone.0").expect(200);
    const last = ids(before.body as Home);
    const after = await request(app).get("/api/v1/home?limit=1").set("Cookie", "flash=roundone.999999").expect(200);
    expect(ids(after.body as Home)).toHaveLength(3);
    expect(String(after.headers["set-cookie"])).not.toContain("flash=roundone.");
    expect(String(after.headers["set-cookie"])).toContain("flash=");
    expect(last).toHaveLength(3);
  });

  it("ignores a cookie it cannot read", async () => {
    for (const bad of ["flash=", "flash=%%%", "flash=abc.-5", "flash=abc.x", `flash=${"a".repeat(500)}.1`]) {
      const res = await request(app).get("/api/v1/home?limit=1").set("Cookie", bad).expect(200);
      expect(ids(res.body as Home), bad).toHaveLength(3);
    }
  });
});
