import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { CATEGORIES, displayName, slugify } from "../src/db/catalog.js";

const app = createApp();
const url = "/api/v1/internal/fx-refresh";

describe("fx cron endpoint", () => {
  afterEach(() => {
    delete process.env["CRON_SECRET"];
  });

  it("refuses when no CRON_SECRET is configured", async () => {
    await request(app).get(url).expect(503);
  });

  it("rejects a missing or wrong bearer token", async () => {
    process.env["CRON_SECRET"] = "s3cret-value";
    await request(app).get(url).expect(401);
    await request(app).get(url).set("Authorization", "Bearer nope").expect(401);
  });

  it("accepts the right bearer token", async () => {
    process.env["CRON_SECRET"] = "s3cret-value";
    await request(app).get(url).set("Authorization", "Bearer s3cret-value").expect(200, { ok: true });
  });
});

describe("new arrivals cron", () => {
  const today = `d${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const cleanup = async () => {
    const { prisma } = await import("../src/db/prisma.js");
    const ids = (await prisma.product.findMany({ where: { slug: { contains: `-${today}-` } }, select: { id: true } })).map((p) => p.id);
    await prisma.productVariant.deleteMany({ where: { productId: { in: ids } } });
    await prisma.productImage.deleteMany({ where: { productId: { in: ids } } });
    await prisma.product.deleteMany({ where: { id: { in: ids } } });
  };
  afterEach(async () => {
    delete process.env["CRON_SECRET"];
    await cleanup();
  });

  it("needs the cron secret", async () => {
    await request(app).get("/api/v1/internal/new-arrivals").expect(503);
    process.env["CRON_SECRET"] = "s3cret-value";
    await request(app).get("/api/v1/internal/new-arrivals").expect(401);
  });

  it("adds products once per day", async () => {
    process.env["CRON_SECRET"] = "s3cret-value";
    const first = await request(app).get("/api/v1/internal/new-arrivals").set("Authorization", "Bearer s3cret-value").expect(200);
    expect(first.body.created).toBeGreaterThan(0);
    const second = await request(app).get("/api/v1/internal/new-arrivals").set("Authorization", "Bearer s3cret-value").expect(200);
    expect(second.body.created).toBe(0);
  });

  it("gives each new product photos of the item named in its title", async () => {
    process.env["CRON_SECRET"] = "s3cret-value";
    await request(app).get("/api/v1/internal/new-arrivals").set("Authorization", "Bearer s3cret-value").expect(200);
    const { prisma } = await import("../src/db/prisma.js");
    const made = await prisma.product.findMany({ where: { slug: { contains: `-${today}-` } }, select: { title: true, images: { select: { url: true } } } });
    expect(made.length).toBeGreaterThan(0);
    const wrong = made.filter((p) => {
      // The photo files keep the item's original name; the title a shopper reads is its US display name.
      const title = slugify(p.title.replace(/ #\d+$/, ""));
      const shown = p.images.map((i) => /\/demo\/(.+)-[0-9a-f]{8}\.jpg$/.exec(i.url)?.[1]);
      const shownAs = (item: string) => title.endsWith(slugify(displayName(CATEGORIES.flatMap((c) => c.nouns).find((n) => slugify(n[0]) === item)?.[0] ?? item)));
      return shown.length === 0 || !shown.every((item) => item && shownAs(item));
    });
    expect(wrong).toEqual([]);
  });
});
