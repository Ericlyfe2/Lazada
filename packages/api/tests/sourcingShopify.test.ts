import { describe, expect, it } from "vitest";
import { createShopifyAdapter } from "../src/modules/sourcing/adapters/shopify.js";
import type { AdapterContext } from "../src/modules/sourcing/types.js";

// Every response below is SIMULATED from Shopify's published GraphQL Admin API reference. It proves how the adapter handles
// the documented shapes, not that a real store behaves this way.
const resolve = async () => ["93.184.216.34"];
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const ctx = (fetchImpl: typeof fetch, over: Partial<AdapterContext> = {}): AdapterContext => ({
  supplier: { id: "shop1", name: "Test store", endpointUrl: "https://glow-gh.myshopify.com", settings: {}, destinations: ["GH"] },
  credentials: { accessToken: "shpat_test" }, fetchImpl, resolve, now: new Date("2026-12-09T12:00:00Z"), ...over,
});
const variant = (n: number, over: Record<string, unknown> = {}) => ({ id: `gid://shopify/ProductVariant/${n}`, sku: `SKU-${n}`, barcode: null, title: "Black", price: "12.50", inventoryQuantity: 7, inventoryItem: { tracked: true }, selectedOptions: [{ name: "Colour", value: "Black" }], ...over });
const product = (over: Record<string, unknown> = {}) => ({
  id: "gid://shopify/Product/1", title: "Rechargeable lantern", descriptionHtml: "<p>Bright</p>", vendor: "Glowco", productType: "Lighting", onlineStoreUrl: "https://glow-gh.myshopify.com/products/lantern", updatedAt: "2026-12-01T10:00:00Z",
  media: { nodes: [{ image: { url: "https://cdn.shopify.com/a.jpg" } }, {}, null] },
  variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [variant(11), variant(12, { title: "Default Title", selectedOptions: [{ name: "Title", value: "Default Title" }], inventoryItem: { tracked: false }, inventoryQuantity: 0 })] }, ...over,
});

describe("Shopify adapter (SIMULATED responses)", () => {
  it("lists products with the shop's own currency, exact prices, and unknown stock when inventory is untracked", async () => {
    const seen: { url: string; headers: Headers; body: { query: string; variables: Record<string, unknown> } }[] = [];
    const f = (async (u: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(u), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return json({ data: { shop: { currencyCode: "usd" }, products: { pageInfo: { hasNextPage: true, endCursor: "CUR1" }, nodes: [product()] } } });
    }) as typeof fetch;
    const page = await createShopifyAdapter().listProducts!(ctx(f), { cursor: null, pageSize: 50, modifiedSince: new Date("2026-11-30T00:00:00Z") });
    expect(seen[0]!.url).toBe("https://glow-gh.myshopify.com/admin/api/2025-07/graphql.json");
    expect(seen[0]!.headers.get("x-shopify-access-token")).toBe("shpat_test");
    expect(seen[0]!.body.variables).toMatchObject({ first: 6, after: null });
    expect(seen[0]!.body.variables["q"]).toBe("status:active updated_at:>'2026-11-30T00:00:00.000Z'");
    expect(page.next).toBe("CUR1");
    const p = page.items[0]!;
    expect(p).toMatchObject({ externalId: "gid://shopify/Product/1", currency: "USD", brand: "Glowco", categoryPath: "Lighting", images: ["https://cdn.shopify.com/a.jpg"] });
    expect(p.variants.map((v) => [v.externalId, v.costMinor, v.stock, v.name])).toEqual([["gid://shopify/ProductVariant/11", 1250n, 7, "Black"], ["gid://shopify/ProductVariant/12", 1250n, null, "Default"]]);
  });

  it("follows extra variant pages so a product with many variants is not cut short", async () => {
    let calls = 0;
    const f = (async (_u: unknown, init?: RequestInit) => {
      calls += 1;
      const q = JSON.parse(String(init?.body)).query as string;
      if (q.includes("products(first")) return json({ data: { shop: { currencyCode: "GHS" }, products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [product({ variants: { pageInfo: { hasNextPage: true, endCursor: "V1" }, nodes: [variant(1)] } })] } } });
      return json({ data: { product: { variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [variant(2), variant(3)] } } } });
    }) as typeof fetch;
    const page = await createShopifyAdapter().listProducts!(ctx(f), { cursor: null, pageSize: 6 });
    expect(page.items[0]!.variants).toHaveLength(3);
    expect(page.next).toBeNull();
    expect(calls).toBe(2);
  });

  it("drops variants with no readable price instead of importing them at zero", async () => {
    const f = (async () => json({ data: { shop: { currencyCode: "GHS" }, products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [product({ variants: { pageInfo: { hasNextPage: false }, nodes: [variant(1, { price: "1,000" }), variant(2, { price: null }), variant(3)] } })] } } })) as typeof fetch;
    const page = await createShopifyAdapter().listProducts!(ctx(f), { cursor: null, pageSize: 6 });
    expect(page.items[0]!.variants.map((v) => v.externalId)).toEqual(["gid://shopify/ProductVariant/3"]);
  });

  it("reports stock for the variants the store returns and leaves out the rest, and ignores ids that are not variant ids", async () => {
    const sent: unknown[] = [];
    const f = (async (_u: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)).variables);
      return json({ data: { nodes: [{ id: "gid://shopify/ProductVariant/11", inventoryQuantity: -3, inventoryItem: { tracked: true } }, { id: "gid://shopify/ProductVariant/12", inventoryQuantity: 4, inventoryItem: { tracked: false } }, null] } });
    }) as typeof fetch;
    const out = await createShopifyAdapter().getStock!(ctx(f), [
      { externalId: "gid://shopify/ProductVariant/11", productExternalId: "p" }, { externalId: "gid://shopify/ProductVariant/12", productExternalId: "p" },
      { externalId: "gid://shopify/ProductVariant/13", productExternalId: "p" }, { externalId: "1; drop", productExternalId: "p" },
    ]);
    expect(out.get("gid://shopify/ProductVariant/11")).toBe(0);
    expect(out.get("gid://shopify/ProductVariant/12")).toBeNull();
    expect(out.has("gid://shopify/ProductVariant/13")).toBe(false);
    expect(out.has("1; drop")).toBe(false);
    expect((sent[0] as { ids: string[] }).ids).toHaveLength(3);
  });

  it("never sends the token to a host that is not a myshopify.com store, and needs an address and a token", async () => {
    let called = false;
    const f = (async () => { called = true; return json({}); }) as typeof fetch;
    for (const url of ["https://evil.example.com", "https://glow.myshopify.com.evil.com", "https://myshopify.com", "https://a_b.myshopify.com"]) {
      await expect(createShopifyAdapter().healthCheck(ctx(f, { supplier: { id: "s", name: "x", endpointUrl: url, settings: {}, destinations: [] } }))).rejects.toMatchObject({ code: "ENDPOINT_INVALID" });
    }
    await expect(createShopifyAdapter().healthCheck(ctx(f, { supplier: { id: "s", name: "x", endpointUrl: null, settings: {}, destinations: [] } }))).rejects.toMatchObject({ code: "ENDPOINT_MISSING" });
    await expect(createShopifyAdapter().healthCheck(ctx(f, { credentials: {} }))).rejects.toMatchObject({ code: "CREDENTIALS_MISSING" });
    expect(called).toBe(false);
  });

  it("uses a configured API version only if it is a real quarterly release", async () => {
    const urls: string[] = [];
    const f = (async (u: string | URL | Request) => { urls.push(String(u)); return json({ data: { shop: { name: "S", currencyCode: "GHS" }, productsCount: { count: 3 } } }); }) as typeof fetch;
    const s = (v: unknown) => ctx(f, { supplier: { id: "s", name: "x", endpointUrl: "https://glow-gh.myshopify.com/admin", settings: { apiVersion: v }, destinations: [] } });
    await createShopifyAdapter().healthCheck(s("2025-10"));
    await createShopifyAdapter().healthCheck(s("../../x"));
    expect(urls[0]).toContain("/admin/api/2025-10/");
    expect(urls[1]).toContain("/admin/api/2025-07/");
  });

  it("health check reports the store and flags a currency mismatch", async () => {
    const f = (async () => json({ data: { shop: { name: "Glow GH", currencyCode: "USD" }, productsCount: { count: 42 } } })) as typeof fetch;
    expect(await createShopifyAdapter().healthCheck(ctx(f))).toMatchObject({ ok: true, detail: expect.stringContaining("42 product") });
    const bad = await createShopifyAdapter().healthCheck(ctx(f, { supplier: { id: "s", name: "x", endpointUrl: "https://glow-gh.myshopify.com", settings: { currency: "GHS" }, destinations: [] } }));
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/USD.*GHS/);
  });

  it("maps refusals, throttling and GraphQL errors to explicit errors", async () => {
    const run = (res: () => Response) => createShopifyAdapter().healthCheck(ctx((async () => res()) as typeof fetch));
    await expect(run(() => new Response("no", { status: 401 }))).rejects.toMatchObject({ code: "SUPPLIER_AUTH" });
    await expect(run(() => new Response("slow", { status: 429 }))).rejects.toMatchObject({ code: "SUPPLIER_RATE_LIMITED" });
    await expect(run(() => json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }))).rejects.toMatchObject({ code: "SUPPLIER_RATE_LIMITED" });
    await expect(run(() => json({ errors: [{ message: "denied", extensions: { code: "ACCESS_DENIED" } }] }))).rejects.toMatchObject({ code: "SUPPLIER_AUTH", message: expect.stringContaining("read_inventory") });
    await expect(run(() => json({ errors: [{ message: "boom" }] }))).rejects.toMatchObject({ code: "SUPPLIER_ERROR" });
    await expect(run(() => new Response("<html>", { status: 200 }))).rejects.toMatchObject({ code: "SUPPLIER_BAD_RESPONSE" });
    await expect(run(() => new Response("", { status: 402 }))).rejects.toMatchObject({ code: "SUPPLIER_ERROR" });
  });

  it("refuses a product id that is not a Shopify product id and refuses a private address", async () => {
    await expect(createShopifyAdapter().getProduct!(ctx(fetch), "1 OR 1=1")).rejects.toMatchObject({ code: "SUPPLIER_BAD_ID" });
    const f = (async () => json({})) as typeof fetch;
    await expect(createShopifyAdapter().healthCheck(ctx(f, { resolve: async () => ["10.0.0.5"] }))).rejects.toThrow();
  });
});
