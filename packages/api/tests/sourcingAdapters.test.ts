import { beforeEach, describe, expect, it } from "vitest";
import { createCjAdapter, forgetCjToken } from "../src/modules/sourcing/adapters/cj.js";
import { createFeedAdapter, parseCsv, productsFromCsv, productsFromJson } from "../src/modules/sourcing/adapters/feed.js";
import { createWooAdapter } from "../src/modules/sourcing/adapters/woocommerce.js";
import { getAdapter, integrationInfo, listIntegrations } from "../src/modules/sourcing/registry.js";
import type { AdapterContext } from "../src/modules/sourcing/types.js";

// Every response below is SIMULATED from the vendors' public documentation. None of this proves a live account works.
const resolve = async () => ["93.184.216.34"];
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
const ctx = (fetchImpl: typeof fetch, over: Partial<AdapterContext> = {}): AdapterContext => ({
  supplier: { id: "sup1", name: "Test", endpointUrl: "https://shop.example.com", settings: { currency: "GHS" }, destinations: ["GH"] },
  credentials: {}, fetchImpl, resolve, now: new Date("2026-12-09T12:00:00Z"), ...over,
});

describe("feed adapter (CSV/JSON)", () => {
  const csv = [
    "id,title,description,brand,category,currency,image_urls,price,stock,variant_id,variant_name,option_1_name,option_1_value",
    'P1,"Cable, braided",Strong,Acme,Cables,GHS,https://cdn.example.com/a.jpg|https://cdn.example.com/b.jpg,12.50,10,V1,Black,Colour,Black',
    "P1,Cable braided,Strong,Acme,Cables,GHS,https://cdn.example.com/a.jpg,14.00,,V2,White,Colour,White",
    "P2,Lamp,,,Home,GHS,https://cdn.example.com/l.jpg,99.99,0,,,,",
  ].join("\r\n");

  it("parses RFC 4180 quoting, BOM and blank-line noise", () => {
    expect(parseCsv('﻿a,b\n"x,1","he said ""hi"""\n\n')).toEqual([["a", "b"], ["x,1", 'he said "hi"']]);
  });
  it("groups variant rows into products and keeps blank stock as unknown (not zero)", () => {
    const ps = productsFromCsv(csv);
    expect(ps.map((p) => p.externalId)).toEqual(["P1", "P2"]);
    expect(ps[0]!.title).toBe("Cable, braided");
    expect(ps[0]!.images).toHaveLength(2);
    expect(ps[0]!.variants.map((v) => [v.externalId, v.costMinor, v.stock])).toEqual([["V1", 1250n, 10], ["V2", 1400n, null]]);
    expect(ps[1]!.variants[0]!.stock).toBe(0);
    expect(ps[1]!.variants[0]!.costMinor).toBe(9999n);
  });
  it("rejects a CSV without the required columns", () => {
    expect(() => productsFromCsv("name,cost\nx,1")).toThrow(/columns/);
  });
  it("parses the JSON format and survives bad prices", () => {
    const ps = productsFromJson(JSON.stringify({ products: [{ id: 7, title: "Phone", currency: "ghs", images: ["https://cdn.example.com/p.jpg"], variants: [{ id: "a", price: "1,000", stock: 3 }, { id: "b", price: "20.5", stock: -1 }] }] }));
    expect(ps[0]!.currency).toBe("GHS");
    expect(ps[0]!.variants[0]!.costMinor).toBe(0n); // unparseable price becomes 0, which normalisation then drops
    expect(ps[0]!.variants[1]!.costMinor).toBe(2050n);
    expect(ps[0]!.variants[1]!.stock).toBeNull();
    expect(() => productsFromJson("{nope")).toThrow(/JSON/);
  });
  it("lists a feed over safeFetch with paging and refuses private hosts", async () => {
    const a = createFeedAdapter("csv");
    const c = ctx((async () => new Response(csv)) as typeof fetch, { supplier: { id: "s", name: "F", endpointUrl: "https://feeds.example.com/p.csv", settings: {}, destinations: [] } });
    const page1 = await a.listProducts!(c, { cursor: null, pageSize: 1 });
    expect(page1.items).toHaveLength(1);
    expect(page1.next).toBe("1");
    expect((await a.listProducts!(c, { cursor: page1.next, pageSize: 1 })).next).toBeNull();
    const priv = ctx((async () => new Response(csv)) as typeof fetch, { resolve: async () => ["10.0.0.1"], supplier: { id: "s", name: "F", endpointUrl: "https://feeds.example.com/p.csv", settings: {}, destinations: [] } });
    await expect(a.healthCheck(priv)).rejects.toBeTruthy();
  });
});

describe("WooCommerce adapter", () => {
  const sent: { url: string; auth: string | null }[] = [];
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    sent.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.includes("/products/9/variations")) return json([{ id: 91, sku: "S-M", price: "30.00", manage_stock: true, stock_quantity: 4, attributes: [{ name: "Size", option: "M" }] }, { id: 92, price: "", stock_status: "outofstock" }]);
    if (url.includes("/products?")) return json([
      { id: 8, name: "Mug", price: "5.00", manage_stock: false, stock_status: "instock", images: [{ src: "https://shop.example.com/m.jpg" }], categories: [{ name: "Kitchen" }], description: "<p>Nice</p>" },
      { id: 9, name: "Shirt", type: "variable", variations: [91, 92], images: [{ src: "https://shop.example.com/s.jpg" }] },
    ], { headers: { "x-wp-total": "3", "x-wp-totalpages": "2" } });
    return json({ code: "no" }, { status: 404 });
  }) as typeof fetch;

  it("pages, reads variations, never turns 'in stock' without a count into a number", async () => {
    const c = ctx(f, { credentials: { consumerKey: "ck", consumerSecret: "cs" } });
    const page = await createWooAdapter().listProducts!(c, { cursor: null, pageSize: 2 });
    expect(page.next).toBe("2");
    expect(page.items[0]!.variants[0]).toMatchObject({ costMinor: 500n, stock: null });
    expect(page.items[1]!.variants).toHaveLength(1); // the variation with no price is dropped
    expect(page.items[1]!.variants[0]).toMatchObject({ externalId: "91", costMinor: 3000n, stock: 4, sku: "S-M" });
    expect(sent[0]!.auth).toBe(`Basic ${Buffer.from("ck:cs").toString("base64")}`);
  });
  it("requires credentials and a store currency", async () => {
    await expect(createWooAdapter().listProducts!(ctx(f), { cursor: null, pageSize: 1 })).rejects.toMatchObject({ code: "CREDENTIALS_MISSING" });
    const noCur = ctx(f, { credentials: { consumerKey: "a", consumerSecret: "b" } });
    noCur.supplier.settings = {};
    await expect(createWooAdapter().listProducts!(noCur, { cursor: null, pageSize: 1 })).rejects.toMatchObject({ code: "CURRENCY_MISSING" });
  });
  it("maps a 401 to a clear auth error", async () => {
    const c = ctx((async () => new Response("no", { status: 401 })) as typeof fetch, { credentials: { consumerKey: "a", consumerSecret: "b" } });
    await expect(createWooAdapter().healthCheck(c)).rejects.toMatchObject({ code: "SUPPLIER_AUTH" });
  });
});

describe("CJdropshipping adapter (simulated)", () => {
  beforeEach(() => forgetCjToken("sup1"));
  const calls: string[] = [];
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    calls.push(`${init?.method ?? "GET"} ${url.replace("https://developers.cjdropshipping.com/api2.0/v1", "")}`);
    const ok = (data: unknown) => json({ code: 200, result: true, message: "Success", data });
    if (url.endsWith("/authentication/getAccessToken")) return ok({ accessToken: "TOKEN", accessTokenExpiryDate: "2027-06-01T00:00:00+08:00" });
    if (new Headers(init?.headers).get("CJ-Access-Token") !== "TOKEN") return json({ code: 1600001, result: false, message: "Invalid token" }, { status: 401 });
    if (url.includes("/product/listV2")) return ok({ totalRecords: 2, totalPages: 1, content: [{ productList: [{ id: "PID1", nameEn: "Desk lamp", sku: "CJ-1", bigImage: "https://cc-west-usa.oss-us-west-1.aliyuncs.com/a.jpg", nowPrice: "3.20 -- 4.80", threeCategoryName: "Lamps", warehouseInventoryNum: 120, deliveryCycle: "7-12" }] }] });
    if (url.includes("/product/stock/queryBySku")) return ok([{ totalInventoryNum: 40 }, { totalInventoryNum: 15 }]);
    if (url.includes("/logistic/freightCalculate")) return ok([{ logisticName: "Pricey", logisticPrice: 9.5, logisticAging: "5-8" }, { logisticName: "CJPacket", logisticPrice: 4.25, logisticAging: "10-18" }]);
    if (url.includes("/shopping/order/createOrderV2")) return ok({ orderId: "CJ-ORD-1", orderStatus: "CREATED" });
    if (url.includes("/shopping/order/getOrderDetail")) return ok({ orderStatus: "SHIPPED", trackNumber: "TRK123", trackingProvider: "CJPacket" });
    return json({ code: 1600100, result: false, message: "?" });
  }) as typeof fetch;
  const c = () => ctx(f, { credentials: { apiKey: "KEY" } });

  it("authenticates once, lists with the upper price of a range, and parses the delivery window", async () => {
    const page = await createCjAdapter().listProducts!(c(), { cursor: null, pageSize: 20 });
    expect(page.items[0]).toMatchObject({ externalId: "PID1", currency: "USD", shipDaysMin: 7, shipDaysMax: 12 });
    expect(page.items[0]!.variants[0]).toMatchObject({ costMinor: 480n, stock: 120 });
    expect(calls.filter((x) => x.includes("getAccessToken"))).toHaveLength(1);
  });
  it("sums warehouse stock, quotes the cheapest method to Ghana in USD, never invents when missing", async () => {
    const a = createCjAdapter();
    expect((await a.getStock!(c(), [{ externalId: "v", sku: "CJ-1", productExternalId: "PID1" }, { externalId: "w", productExternalId: "PID1" }])).get("v")).toBe(55);
    const q = await a.quoteShipping!(c(), "VID", 1, "US");
    expect(q).toMatchObject({ amount: 425n, currency: "USD", daysMin: 10, daysMax: 18, carrier: "CJPacket" });
    const none = ctx((async (u: string | URL | Request) => String(u).endsWith("getAccessToken") ? json({ code: 200, result: true, data: { accessToken: "TOKEN" } }) : json({ code: 200, result: true, data: [] })) as typeof fetch, { credentials: { apiKey: "KEY" } });
    forgetCjToken("sup1");
    expect(await a.quoteShipping!(none, "VID", 1, "US")).toBeNull();
  });
  it("creates an order unpaid (payType 3) with the quoted method and reads tracking", async () => {
    const bodies: string[] = [];
    const spy = (async (u: string | URL | Request, init?: RequestInit) => { if (String(u).includes("createOrderV2")) bodies.push(String(init?.body)); return f(u, init); }) as typeof fetch;
    const a = createCjAdapter();
    const placed = await a.placeOrder!(ctx(spy, { credentials: { apiKey: "KEY" } }), { orderRef: "LZ-1", lines: [{ variantExternalId: "VID", qty: 2 }], ship: { name: "Ama", phone: "(555) 234-5678", line1: "1 Main St", city: "Austin", region: "TX", postalCode: "78701", country: "US" } });
    expect(placed).toMatchObject({ externalOrderId: "CJ-ORD-1", status: "SUBMITTED" });
    const body = JSON.parse(bodies[0]!);
    expect(body).toMatchObject({ payType: 3, shippingCountryCode: "US", shippingCountry: "United States", shippingProvince: "Texas", shippingZip: "78701", logisticName: "CJPacket", orderNumber: "LZ-1" });
    const t = await a.getOrder!(c(), "CJ-ORD-1");
    expect(t).toMatchObject({ status: "SHIPPED", trackingNumber: "TRK123" });
  });
  it("maps bad credentials and missing keys to explicit errors", async () => {
    forgetCjToken("sup1");
    await expect(createCjAdapter().healthCheck(ctx(f))).rejects.toMatchObject({ code: "CREDENTIALS_MISSING" });
    const bad = ctx((async () => json({ code: 1600001, result: false, message: "bad key" }, { status: 401 })) as typeof fetch, { credentials: { apiKey: "x" } });
    await expect(createCjAdapter().healthCheck(bad)).rejects.toMatchObject({ code: "SUPPLIER_AUTH" });
  });
});

describe("capability registry", () => {
  it("never claims what is not built, and says what is unverified", () => {
    const all = listIntegrations();
    expect(integrationInfo("DAWUROBO").capabilities).toMatchObject({ listProducts: true, stock: true, placeOrder: false, shippingQuote: false });
    expect(integrationInfo("DAWUROBO").credentialFields).toEqual(["apiKey", "signingSecret"]);
    expect(integrationInfo("DAWUROBO").note).toMatch(/NOT yet run against a live/);
    expect(() => getAdapter("DAWUROBO")).not.toThrow();
    expect(integrationInfo("SHOPIFY").capabilities).toMatchObject({ listProducts: true, stock: true, placeOrder: false, shippingQuote: false });
    expect(integrationInfo("SHOPIFY").note).toMatch(/NOT yet run against a live store/);
    expect(integrationInfo("WOOCOMMERCE").capabilities.placeOrder).toBe(false);
    expect(integrationInfo("CJ_DROPSHIPPING").note).toMatch(/NOT yet run against a live/);
    expect(all.map((i) => i.integration).sort()).toEqual(["CJ_DROPSHIPPING", "CSV_FEED", "DAWUROBO", "JSON_FEED", "MANUAL", "SHOPIFY", "WOOCOMMERCE", "XML_FEED"]);
  });
});
