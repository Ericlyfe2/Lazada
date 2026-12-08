import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/createApp.js";
import { env } from "../src/config/env.js";

// 20 requests a minute; answers 503 while Facebook is unconfigured, which needs no database.
const LIMITED = "/api/v1/auth/facebook/start";

/** The app as it is served: mounted under the outer app in src/index.ts. */
function served(onVercel: boolean) {
  vi.stubEnv("VERCEL", onVercel ? "1" : "");
  const app = express();
  app.use(createApp());
  return app;
}

async function statusFor(app: express.Express, ip: string): Promise<number> {
  return (await request(app).post(LIMITED).set("X-Forwarded-For", ip)).status;
}

describe("rate limits", () => {
  env.FACEBOOK_APP_ID = undefined;
  afterEach(() => vi.unstubAllEnvs());

  it("counts each visitor separately behind Vercel's proxy", async () => {
    const app = served(true);
    vi.stubEnv("NODE_ENV", "development"); // the limiter is off under test
    for (let i = 0; i < 20; i++) expect(await statusFor(app, "203.0.113.1")).toBe(503);
    expect(await statusFor(app, "203.0.113.1")).toBe(429);
    expect(await statusFor(app, "203.0.113.2")).toBe(503);
  });

  it("ignores a forwarded address when there is no proxy to vouch for it", async () => {
    const app = served(false);
    vi.stubEnv("NODE_ENV", "development");
    for (let i = 0; i < 20; i++) await statusFor(app, `203.0.113.${i}`);
    expect(await statusFor(app, "203.0.113.99")).toBe(429);
  });
});
