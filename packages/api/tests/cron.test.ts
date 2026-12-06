import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";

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
});
