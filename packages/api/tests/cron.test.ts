import request from "supertest";
import { afterEach, describe, it } from "vitest";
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
