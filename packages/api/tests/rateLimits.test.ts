import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { redis } from "../src/db/redis.js";
import { prisma } from "../src/db/prisma.js";
import { rateLimit } from "../src/middleware/rateLimit.js";

/** Payment endpoints refuse a flood. The limiter is normally skipped in tests; this file switches it on. */
const previous = process.env["RATE_LIMIT_IN_TEST"];
const startedAt = new Date();
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  process.env["RATE_LIMIT_IN_TEST"] = "1";
  app = createApp();
});
afterAll(async () => {
  if (previous === undefined) delete process.env["RATE_LIMIT_IN_TEST"];
  else process.env["RATE_LIMIT_IN_TEST"] = previous;
  // The webhook flood records one row per request; remove only the rows this file made.
  await prisma.paymentWebhookEvent.deleteMany({ where: { provider: "MTN_MOMO", outcome: "NO_ATTEMPT", receivedAt: { gte: startedAt } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("rate limits on money endpoints", () => {
  it("stops a flood of cancel requests after 20 a minute, before any work is done", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 22; i += 1) codes.push((await request(app).post("/api/v1/payments/attempts/none/cancel")).status);
    expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true); // signed out, counted but not throttled yet
    expect(codes.slice(20)).toEqual([429, 429]);
  });

  it("stops a flood of order placements after 30 a minute", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 32; i += 1) codes.push((await request(app).post("/api/v1/orders").send({})).status);
    expect(codes.slice(0, 30).every((c) => c === 401)).toBe(true);
    expect(codes[30]).toBe(429);
    const body = (await request(app).post("/api/v1/orders").send({})).body;
    expect(body.error.code).toBe("RATE_LIMITED");
  });

  it("limits provider callbacks only at a flood level, so a real burst from a provider still gets through", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 40; i += 1) codes.push((await request(app).post("/api/v1/payments/webhooks/mtn").send({ referenceId: `none-${i}` })).status);
    expect(codes.every((c) => c === 200)).toBe(true);
  });

  // These two call the middleware directly and change the environment only inside one synchronous block, so no other
  // code in the worker can observe the change.
  const hit = (limit: ReturnType<typeof rateLimit>): unknown => {
    try {
      limit({ ip: "10.9.9.9" } as never, {} as never, () => undefined);
      return undefined;
    } catch (e) {
      return e;
    }
  };
  const withEnv = (vars: Record<string, string | undefined>, run: () => void): void => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      run();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  it("ignores the browser-suite opt-out in production, so a stray setting cannot switch the limits off", () => {
    withEnv({ NODE_ENV: "production", RATE_LIMIT_OFF: "1" }, () => {
      const limit = rateLimit(2, 60_000);
      expect(hit(limit)).toBeUndefined();
      expect(hit(limit)).toBeUndefined();
      expect(hit(limit)).toMatchObject({ status: 429, code: "RATE_LIMITED" });
    });
  });

  it("honours the opt-out outside production, which is how the browser suite avoids its own throttling", () => {
    withEnv({ NODE_ENV: "development", RATE_LIMIT_OFF: "1" }, () => {
      const limit = rateLimit(2, 60_000);
      for (let i = 0; i < 5; i += 1) expect(hit(limit)).toBeUndefined();
    });
    withEnv({ NODE_ENV: "development", RATE_LIMIT_OFF: undefined }, () => {
      const limit = rateLimit(2, 60_000);
      expect([hit(limit), hit(limit), hit(limit)].map((e) => (e ? "limited" : "ok"))).toEqual(["ok", "ok", "limited"]);
    });
  });
});
