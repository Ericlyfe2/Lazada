import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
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

  it("never answers 'not modified' from size and date alone, so a redeploy cannot leave a stale page", async () => {
    // Vercel gives every build the same file date, and hashed names keep index.html the same size.
    const dir = process.env["WEB_DIST"] as string;
    const page = (hash: string) => {
      writeFileSync(join(dir, "index.html"), `<!doctype html><script src=/assets/app-${hash}.js></script>`);
      utimesSync(join(dir, "index.html"), new Date(0), new Date(0));
    };
    page("aaa");
    const app = createApp();
    for (const path of ["/", "/index.html", "/mall"]) {
      page("aaa");
      const old = await request(app).get(path).expect(200);
      page("bbb");
      const next = await request(app)
        .get(path)
        .set("If-None-Match", old.headers["etag"] ?? "none")
        .set("If-Modified-Since", old.headers["last-modified"] ?? new Date().toUTCString())
        .expect(200);
      expect(next.text).toContain("app-bbb.js");
    }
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
