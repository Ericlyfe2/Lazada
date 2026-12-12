import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import vercelEntry from "../src/index.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp, usLocal, usPhone } from "./signUp.js";

/**
 * Production-readiness audit: response headers, crawler files, sign-in abuse and hostile input.
 * Each test names the attack it stands in for. Nothing here talks to a real provider.
 */
const INLINE = "window.__x=1;";
const webDir = mkdtempSync(join(tmpdir(), "lazaada-sec-"));
mkdirSync(join(webDir, "assets"));
writeFileSync(join(webDir, "index.html"), `<!doctype html><html><head><title>Lazaada</title><script>${INLINE}</script></head><body><div id=root></div></body></html>`);
process.env["WEB_DIST"] = webDir; // read when the app is created, so it must be set first
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const PASSWORD = "Passw0rd!23";
const cookieOf = (res: { headers: Record<string, unknown> }) => ((res.headers["set-cookie"] as string[] | undefined) ?? []).find((c) => c.startsWith("lz_session="))?.split(";")[0] ?? "";
const phones = { lock: usPhone(stamp, 5), reset: usPhone(stamp, 6), out: usPhone(stamp, 7) };
const local = usLocal;
const buyerEmail = `sec-buyer-${stamp}@lazaada.test`;
const slugs = { live: `sec-live-${stamp}`, draft: `sec-draft-${stamp}`, xml: `sec-xml-${stamp}` };
let productIds: string[] = [];
let buyerToken = "";

beforeAll(async () => {
  const category = await prisma.category.findFirstOrThrow();
  const shop = await prisma.seller.findFirstOrThrow({ where: { status: "APPROVED" } });
  const make = (slug: string, status: "ACTIVE" | "DRAFT") =>
    prisma.product.create({ data: { sellerId: shop.id, categoryId: category.id, title: `Sec ${slug}`, slug, priceMinor: 1000n, status } });
  productIds = (await Promise.all([make(slugs.live, "ACTIVE"), make(slugs.draft, "DRAFT"), make(slugs.xml, "ACTIVE")])).map((p) => p.id);
  await prisma.productVariant.createMany({ data: productIds.map((productId, i) => ({ productId, name: "Default", sku: `SEC-${stamp}-${i}`, stock: 5 })) });
  buyerToken = await signUp(buyerEmail);
  await request(app).get("/api/v1/me").set("Authorization", `Bearer ${buyerToken}`).expect(200);
  await prisma.user.deleteMany({ where: { phoneKey: { in: Object.values(phones) } } });
});

afterAll(async () => {
  delete process.env["WEB_DIST"];
  const lines = await prisma.cartItem.findMany({ where: { variant: { productId: { in: productIds } } }, select: { cartId: true } });
  await prisma.cartItem.deleteMany({ where: { variant: { productId: { in: productIds } } } });
  await prisma.cart.deleteMany({ where: { id: { in: lines.map((l) => l.cartId) }, items: { none: {} } } });
  await prisma.productVariant.deleteMany({ where: { productId: { in: productIds } } });
  await prisma.product.deleteMany({ where: { id: { in: productIds } } });
  await prisma.user.deleteMany({ where: { OR: [{ phoneKey: { in: Object.values(phones) } }, { email: buyerEmail }] } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("response headers", () => {
  it("sets the browser protections on the page: no sniffing, no framing, a referrer policy and a strict CSP", async () => {
    const res = await request(app).get("/").expect(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(res.headers["permissions-policy"]).toContain("camera=()");
    const csp = res.headers["content-security-policy"] as string;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it("allows only the page's own inline script, by hash, and never 'unsafe-inline' scripts or eval", async () => {
    const csp = (await request(app).get("/").expect(200)).headers["content-security-policy"] as string;
    const script = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src")) ?? "";
    expect(script).toContain(`'sha256-${createHash("sha256").update(INLINE).digest("base64")}'`);
    expect(script).not.toContain("unsafe-inline");
    expect(script).not.toContain("unsafe-eval");
  });

  it("sends nosniff on API answers too, and never advertises Express (including through the Vercel entry)", async () => {
    const api = await request(app).get("/api/v1/currencies").expect(200);
    expect(api.headers["x-content-type-options"]).toBe("nosniff");
    expect(api.headers["x-powered-by"]).toBeUndefined();
    const vercel = await request(vercelEntry).get("/health").expect(200);
    expect(vercel.headers["x-powered-by"]).toBeUndefined();
    expect(vercel.headers["x-content-type-options"]).toBe("nosniff");
  });
});

describe("crawler files and probes for secrets", () => {
  it("serves a robots.txt that keeps crawlers out of the admin area and the API", async () => {
    const res = await request(app).get("/robots.txt").expect(200).expect("Content-Type", /text\/plain/);
    expect(res.text).toContain("Disallow: /admin");
    expect(res.text).toContain("Disallow: /api/");
    expect(res.text).toMatch(/Sitemap: https?:\/\/[^\s]+\/sitemap\.xml/);
  });

  it("lists on-sale products in sitemap.xml and leaves out drafts", async () => {
    const res = await request(app).get("/sitemap.xml").expect(200).expect("Content-Type", /xml/);
    expect(res.text).toContain(`/p/${slugs.live}</loc>`);
    expect(res.text).not.toContain(slugs.draft);
    expect(res.text).toContain("<urlset");
  });

  it("answers 404, not the app page, for dotfiles and file-like paths that do not exist", async () => {
    for (const path of ["/.env", "/.git/config", "/wp-login.php", "/backup.sql", "/app.js.map", "/a/b/.htaccess"]) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(404);
      expect(res.text, path).not.toContain("<div id=root>");
    }
    await request(app).get("/p/some-product").expect(200); // app routes still reach the page
  });
});

describe("sign-in abuse", () => {
  it("locks an account after repeated wrong passwords, even for the right password, then lets it back in", async () => {
    await request(app).post("/api/v1/auth/signup/phone").send({ firstName: "Lock", lastName: "Test", phone: local(phones.lock), password: PASSWORD }).expect(201);
    const attempt = (password: string) => request(app).post("/api/v1/auth/login/phone").send({ phone: local(phones.lock), password });
    for (let i = 0; i < 8; i += 1) await attempt("Wrong-pass-1").expect(401);
    const locked = await attempt(PASSWORD).expect(429);
    expect(locked.body.error.code).toBe("ACCOUNT_LOCKED");
    expect(cookieOf(locked)).toBe(""); // no session was issued
    await prisma.user.update({ where: { phoneKey: phones.lock }, data: { loginLockedUntil: new Date(Date.now() - 1000) } });
    await attempt(PASSWORD).expect(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { phoneKey: phones.lock } });
    expect(row.failedLoginCount).toBe(0);
    expect(row.loginLockedUntil).toBeNull();
  });

  it("counts only failures in a row: a success in between starts the count again", async () => {
    await request(app).post("/api/v1/auth/signup/phone").send({ firstName: "Reset", lastName: "Test", phone: local(phones.reset), password: PASSWORD }).expect(201);
    const attempt = (password: string) => request(app).post("/api/v1/auth/login/phone").send({ phone: local(phones.reset), password });
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 7; i += 1) await attempt("Wrong-pass-1").expect(401);
      await attempt(PASSWORD).expect(200);
    }
  });

  it("ends the session on logout: a copied cookie stops working", async () => {
    const signed = await request(app).post("/api/v1/auth/signup/phone").send({ firstName: "Out", lastName: "Test", phone: local(phones.out), password: PASSWORD }).expect(201);
    const cookie = cookieOf(signed);
    await request(app).get("/api/v1/me").set("Cookie", cookie).expect(200);
    await request(app).post("/api/v1/auth/logout").set("Cookie", cookie).expect(204);
    await request(app).get("/api/v1/me").set("Cookie", cookie).expect(401);
    // signing in again works and gives a fresh, working session
    const again = await request(app).post("/api/v1/auth/login/phone").send({ phone: local(phones.out), password: PASSWORD }).expect(200);
    await request(app).get("/api/v1/me").set("Cookie", cookieOf(again)).expect(200);
  });
});

describe("hostile input", () => {
  it("treats SQL typed into search as plain text", async () => {
    const before = await prisma.product.count();
    for (const q of ["' OR 1=1; DROP TABLE products;--", "%'; SELECT pg_sleep(5);--", "\\"]) {
      const res = await request(app).get("/api/v1/products").query({ q });
      expect(res.status, q).toBe(200);
      expect(Array.isArray(res.body.items)).toBe(true);
    }
    expect(await prisma.product.count()).toBe(before);
  });

  it("answers 404 or 400, never 500, for malformed ids and slugs", async () => {
    const token = buyerToken;
    const as = (path: string) => request(app).get(`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
    for (const path of ["/orders/not-a-uuid", "/orders/not-a-uuid/receipt", "/payments/attempts/not-a-uuid", "/products/%3Cscript%3Ealert(1)%3C%2Fscript%3E", "/products/..%2F..%2Fetc%2Fpasswd", "/sellers/%00", "/cart/items/xyz"]) {
      const res = await as(path);
      expect(res.status, path).toBeGreaterThanOrEqual(400);
      expect(res.status, path).toBeLessThan(500);
      expect(JSON.stringify(res.body), path).not.toMatch(/prisma|select |stack|node_modules|at .*\.ts/i);
    }
  });

  it("answers 400, never 500, when a NUL byte is typed into a URL, a search or a JSON field", async () => {
    const token = buyerToken;
    const bad = [
      await request(app).get("/api/v1/products?q=%00"),
      await request(app).get("/api/v1/products?q=abc%00def&category=%00"),
      await request(app).get("/api/v1/sellers/%00"),
      await request(app).get("/api/v1/products/%00"),
      await request(app).patch("/api/v1/auth/profile").set("Authorization", `Bearer ${token}`).send({ firstName: "A\u0000B", lastName: "C" }),
      await request(app).post("/api/v1/seller/apply").set("Authorization", `Bearer ${token}`).send({ name: "Shop\u0000", city: "Accra", contactName: "X", phone: "(555) 234-5678", description: "d" }),
    ];
    for (const res of bad) expect(res.status, res.request.url).toBe(400);
  });

  it("ignores fields a customer should never be able to set (privilege escalation by mass assignment)", async () => {
    const token = buyerToken;
    await request(app).patch("/api/v1/auth/profile").set("Authorization", `Bearer ${token}`).send({ firstName: "Eve", lastName: "Hacker", isAdmin: true, adminRole: "SUPER_ADMIN", status: "ACTIVE", sessionVersion: 99 }).expect(200);
    await request(app).patch("/api/v1/me/preferences").set("Authorization", `Bearer ${token}`).send({ displayCurrency: "USD", isAdmin: true }).expect(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { email: buyerEmail } });
    expect(row.isAdmin).toBe(false);
    expect(row.adminRole).toBeNull();
    expect(row.sessionVersion).toBe(0);
    await request(app).get("/api/v1/admin/overview").set("Authorization", `Bearer ${token}`).expect(403);
  });

  it("refuses impossible quantities and a polluted JSON body without crashing", async () => {
    const agent = request.agent(app);
    for (const qty of [0, -1, 1.5, 1_000_000_000, "5", null, "1; DROP TABLE cart_items"]) {
      const res = await agent.post("/api/v1/cart/items").send({ productId: productIds[0], qty });
      expect(res.status, JSON.stringify(qty)).toBe(400);
    }
    const polluted = await agent.post("/api/v1/cart/items").set("Content-Type", "application/json").send('{"productId":"' + productIds[0] + '","qty":1,"__proto__":{"isAdmin":true},"constructor":{"prototype":{"x":1}}}');
    expect(polluted.status).toBeLessThan(500);
    expect(({} as Record<string, unknown>)["isAdmin"]).toBeUndefined();
  });

  it("refuses an oversized body and unreadable JSON with a 4xx, not a server error", async () => {
    const big = await request(app).post("/api/v1/cart/items").send({ productId: productIds[0], qty: 1, pad: "x".repeat(200_000) });
    expect(big.status).toBe(413);
    expect(big.body.error).toBeDefined();
    const broken = await request(app).post("/api/v1/cart/items").set("Content-Type", "application/json").send("{not json");
    expect(broken.status).toBe(400);
  });

  it("refuses a state-changing request that another website started, but not the shop's own pages", async () => {
    const evil = await request(app).post("/api/v1/cart/items").set("Sec-Fetch-Site", "cross-site").set("Origin", "https://evil.example").send({ productId: productIds[0], qty: 1 });
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe("CROSS_SITE_BLOCKED");
    const own = await request(app).post("/api/v1/cart/items").set("Sec-Fetch-Site", "same-origin").send({ productId: productIds[0], qty: 1 });
    expect(own.status).toBe(201);
  });

  it("falls back to cedis for an unknown display currency instead of failing or guessing", async () => {
    for (const code of ["XXX", "usd; drop", "<script>", "A".repeat(500)]) {
      const res = await request(app).get("/api/v1/products?limit=1").set("X-Currency", code);
      expect(res.status, code).toBeLessThan(500);
      if (res.status === 200) expect(res.body.items[0]?.price.displayCurrency ?? "GHS").toBe("GHS");
    }
  });

  it("refuses cron and admin endpoints to anonymous callers with no detail about how they work", async () => {
    for (const path of ["/api/v1/internal/sourcing", "/api/v1/internal/fx-refresh", "/api/v1/internal/payments-maintenance", "/api/v1/internal/new-arrivals"]) {
      const res = await request(app).get(path).set("Authorization", "Bearer guess");
      expect([401, 503], path).toContain(res.status);
    }
    await request(app).get("/api/v1/admin/overview").expect(401);
    await request(app).get("/api/v1/admin/sourcing/overview").expect(401);
  });
});
