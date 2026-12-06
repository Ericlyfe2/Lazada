import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";

describe("single-origin web serving", () => {
  beforeAll(() => {
    const dir = mkdtempSync(join(tmpdir(), "lazaada-web-"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>Lazaada</title><div id=root></div>");
    writeFileSync(join(dir, "assets", "app-abc.js"), "console.log(1)");
    process.env["WEB_DIST"] = dir;
  });
  afterAll(() => {
    delete process.env["WEB_DIST"];
  });

  it("serves index.html at / and for client-side routes", async () => {
    const app = createApp();
    await request(app).get("/").expect(200).expect("Content-Type", /html/);
    await request(app).get("/p/some-product").expect(200).expect("Content-Type", /html/);
  });

  it("serves hashed assets with long-lived caching", async () => {
    const res = await request(createApp()).get("/assets/app-abc.js").expect(200);
    expect(res.headers["cache-control"]).toContain("immutable");
  });

  it("still returns JSON 404s under /api", async () => {
    const res = await request(createApp()).get("/api/v1/nope").expect(404);
    expect(res.headers["content-type"]).toMatch(/json/);
  });
});
