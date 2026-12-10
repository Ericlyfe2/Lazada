import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createDawuroboAdapter } from "../src/modules/sourcing/adapters/dawurobo.js";
import type { AdapterContext } from "../src/modules/sourcing/types.js";

// Every response below is SIMULATED from Dawurobo's published docs (docs.dawurobo.com: safe-catalog and
// authentication-and-signing, read 2026-12-10). The docs give field names but no example payloads, so this proves how the
// adapter handles the documented shapes, not that the real service behaves this way.
const resolve = async () => ["93.184.216.34"];
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const ctx = (fetchImpl: typeof fetch, over: Partial<AdapterContext> = {}): AdapterContext => ({
  supplier: { id: "dw1", name: "Dawurobo", endpointUrl: null, settings: {}, destinations: ["GH"] },
  credentials: { apiKey: "pk_staging_test", signingSecret: "sk_test" }, fetchImpl, resolve, now: new Date("2026-12-10T12:00:00Z"), ...over,
});
const product = (n: number, over: Record<string, unknown> = {}) => ({
  product_id: `p${n}`, vendor_id: "v1", vendor_name: "Makola Traders", title: `Product ${n}`, description: "Good", images: ["https://img.example.com/a.jpg"], category: "Fashion", currency: "GHS",
  variants: [{ variant_id: `p${n}-a`, label: "Red", price_ghs: 19.99, in_stock: true }, { variant_id: `p${n}-b`, label: "Blue", price_ghs: 25, in_stock: false }], ...over,
});
const list = (products: unknown[]) => json({ status: "success", data: { products, count: products.length } });
const first = { cursor: null, pageSize: 50 };

describe("Dawurobo adapter (SIMULATED responses)", () => {
  it("signs every request the way the docs describe, with a fresh nonce each time", async () => {
    const seen: { url: URL; headers: Headers }[] = [];
    const f = (async (u: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: new URL(String(u)), headers: new Headers(init?.headers) });
      return list([]);
    }) as typeof fetch;
    const a = createDawuroboAdapter();
    await a.listProducts!(ctx(f), first);
    await a.listProducts!(ctx(f), first);
    const { url, headers } = seen[0]!;
    expect(url.toString()).toBe("https://safe.dawurobo.com/api/v1/safe-catalog/catalog.list?limit=200");
    expect(headers.get("x-api-key")).toBe("pk_staging_test");
    expect(headers.get("x-timestamp")).toBe(String(Date.parse("2026-12-10T12:00:00Z") / 1000));
    const emptyBody = createHash("sha256").update("").digest("hex");
    const canonical = ["GET", "/api/v1/safe-catalog/catalog.list", "?limit=200", emptyBody, headers.get("x-timestamp"), headers.get("x-nonce")].join("\n");
    expect(headers.get("x-signature")).toBe(createHmac("sha256", "sk_test").update(canonical).digest("hex"));
    expect(seen[1]!.headers.get("x-nonce")).not.toBe(headers.get("x-nonce"));
  });

  it("maps a listing with exact cedi prices and never makes up a stock count", async () => {
    const page = await createDawuroboAdapter().listProducts!(ctx((async () => list([product(1)])) as typeof fetch), first);
    const p = page.items[0]!;
    expect(p).toMatchObject({ externalId: "p1", title: "Product 1", currency: "GHS", categoryPath: "Fashion", originCountry: "GH", images: ["https://img.example.com/a.jpg"] });
    expect(p.variants.map((v) => [v.externalId, v.name, v.costMinor, v.stock])).toEqual([["p1-a", "Red", 1999n, null], ["p1-b", "Blue", 2500n, 0]]);
    expect(JSON.stringify(p, (_k, x) => (typeof x === "bigint" ? String(x) : x))).not.toContain("Makola");
  });

  it("offers the admin's chosen number of units for items Dawurobo says are in stock", async () => {
    const c = ctx((async () => list([product(1)])) as typeof fetch);
    c.supplier.settings = { inStockUnits: 5 };
    const page = await createDawuroboAdapter().listProducts!(c, first);
    expect(page.items[0]!.variants.map((v) => v.stock)).toEqual([5, 0]);
  });

  it("drops variants with no usable price instead of importing them at zero", async () => {
    const bad = product(1, { variants: [{ variant_id: "x", label: "A", price_ghs: 0, in_stock: true }, { variant_id: "y", label: "B", in_stock: true }, { variant_id: "z", label: "C", price_ghs: 3, in_stock: true }] });
    const page = await createDawuroboAdapter().listProducts!(ctx((async () => list([bad])) as typeof fetch), first);
    expect(page.items[0]!.variants.map((v) => v.externalId)).toEqual(["z"]);
  });

  it("hands a short catalogue out in pages and says it is complete", async () => {
    const f = (async () => list([product(1), product(2), product(3)])) as typeof fetch;
    const a = createDawuroboAdapter();
    const one = await a.listProducts!(ctx(f), { cursor: null, pageSize: 2 });
    expect(one.items.map((p) => p.externalId)).toEqual(["p1", "p2"]);
    const two = await a.listProducts!(ctx(f), { cursor: one.next, pageSize: 2 });
    expect(two.items.map((p) => p.externalId)).toEqual(["p3"]);
    expect(two.next).toBeNull();
    expect([one.partial, two.partial]).toEqual([false, false]);
  });

  it("when the 200 cap is hit, asks vendor by vendor for the rest and marks the run as possibly incomplete", async () => {
    const capped = Array.from({ length: 200 }, (_, i) => product(i, { vendor_id: i < 100 ? "v1" : "v2" }));
    const asked: string[] = [];
    const f = (async (u: string | URL | Request) => {
      const q = new URL(String(u)).search;
      asked.push(q);
      return q.includes("vendor_id=v1") ? list([product(900)]) : q.includes("vendor_id=v2") ? list([product(901)]) : list(capped);
    }) as typeof fetch;
    const a = createDawuroboAdapter();
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<NonNullable<typeof a.listProducts>>> = await a.listProducts!(ctx(f), { cursor, pageSize: 200 });
      expect(page.partial).toBe(true);
      ids.push(...page.items.map((p) => p.externalId));
      cursor = page.next;
    } while (cursor);
    expect(ids).toHaveLength(202);
    expect(ids.slice(-2)).toEqual(["p900", "p901"]);
    expect(asked).toEqual(["?limit=200", "?limit=200&vendor_id=v1", "?limit=200&vendor_id=v2"]);
  });

  it("refreshes stock with one lookup per product, and a withdrawn product becomes zero", async () => {
    const asked: string[] = [];
    const f = (async (u: string | URL | Request) => {
      const id = new URL(String(u)).searchParams.get("product_id")!;
      asked.push(id);
      if (id === "gone") return json({ status: "error", code: "PRODUCT_NOT_FOUND", message: "no" }, { status: 404 });
      return json({ status: "success", data: product(1) });
    }) as typeof fetch;
    const c = ctx(f);
    c.supplier.settings = { inStockUnits: 4 };
    const stock = await createDawuroboAdapter().getStock!(c, [
      { externalId: "p1-a", productExternalId: "p1" }, { externalId: "p1-b", productExternalId: "p1" }, { externalId: "p1-removed", productExternalId: "p1" }, { externalId: "g-a", productExternalId: "gone" },
    ]);
    expect([...stock]).toEqual([["p1-a", 4], ["p1-b", 0], ["p1-removed", 0], ["g-a", 0]]);
    expect(asked).toEqual(["p1", "gone"]);
  });

  it("reports a working key in the health check", async () => {
    const r = await createDawuroboAdapter().healthCheck(ctx((async () => list([product(1)])) as typeof fetch));
    expect(r.ok).toBe(true);
    expect(r.detail).toContain("1 product");
  });

  it.each([
    [401, "INVALID_SIGNATURE", "SUPPLIER_AUTH"],
    [403, "INSUFFICIENT_SCOPE", "SUPPLIER_AUTH"],
    [429, "RATE_LIMITED", "SUPPLIER_RATE_LIMITED"],
    [400, "VALIDATION_ERROR", "SUPPLIER_ERROR"],
  ])("turns HTTP %i %s into %s and names Dawurobo's own code", async (status, code, expected) => {
    const f = (async () => json({ status: "error", code, message: "nope" }, { status })) as typeof fetch;
    await expect(createDawuroboAdapter().listProducts!(ctx(f), first)).rejects.toMatchObject({ code: expected, message: expect.stringContaining(code) });
  });

  it("refuses to run without both keys, rejects non-JSON, and never follows a redirect with the key attached", async () => {
    const a = createDawuroboAdapter();
    await expect(a.listProducts!(ctx((async () => list([])) as typeof fetch, { credentials: { apiKey: "pk_staging_test" } }), first)).rejects.toMatchObject({ code: "CREDENTIALS_MISSING" });
    await expect(a.listProducts!(ctx((async () => new Response("<html>")) as typeof fetch), first)).rejects.toMatchObject({ code: "SUPPLIER_BAD_RESPONSE" });
    let calls = 0;
    const redirect = (async () => { calls += 1; return new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com/" } }); }) as typeof fetch;
    await expect(a.listProducts!(ctx(redirect), first)).rejects.toMatchObject({ code: "TOO_MANY_REDIRECTS" });
    expect(calls).toBe(1);
  });
});
