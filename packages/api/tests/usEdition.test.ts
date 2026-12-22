import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASE_CURRENCY, SHIPPING_MINOR, formatAddress } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { inlineScriptHashes } from "../src/middleware/securityHeaders.js";
import { getFx } from "../src/modules/sourcing/fx.js";

import { DEFAULT_RULE, priceOffer } from "../src/modules/sourcing/pricing.js";
import { signUp } from "./signUp.js";

/**
 * The American edition: every price is a US dollar amount, phone numbers are US numbers, addresses have a state and
 * a ZIP code, and the Ghana mobile-money wallets are off unless an operator turns them on.
 */
const app = createApp();
const stamp = Date.now();
const email = `us-buyer-${stamp}@lazaada.test`;
let buyer: (verb: "get" | "post" | "patch", path: string) => request.Test;
let userId = "";
let productId = "";
let variantId = "";

const address = { name: "Sam Carter", phone: "(512) 555-0142", line1: "1 Congress Ave", city: "Austin", region: "TX", postalCode: "78701" };
const place = (over: Record<string, unknown> = {}) => buyer("post", "/orders").send({ address: { ...address, ...over }, shippingMethod: "standard", paymentMethod: "cod" });

beforeAll(async () => {
  const token = await signUp(email);
  buyer = (verb, path) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
  userId = (await buyer("get", "/me").expect(200)).body.id;
  const category = await prisma.category.findFirstOrThrow();
  const shop = await prisma.seller.findFirstOrThrow({ where: { status: "APPROVED" } });
  const product = await prisma.product.create({ data: { sellerId: shop.id, categoryId: category.id, title: `US Edition ${stamp}`, slug: `us-edition-${stamp}`, priceMinor: 1999n, status: "ACTIVE" } });
  productId = product.id;
  variantId = (await prisma.productVariant.create({ data: { productId, name: "Default", sku: `US-${stamp}`, stock: 50 } })).id;
});

afterAll(async () => {
  await prisma.order.deleteMany({ where: { userId } });
  await prisma.cartItem.deleteMany({ where: { variantId } });
  await prisma.product.deleteMany({ where: { id: productId } });
  await prisma.address.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("US dollars everywhere", () => {
  it("stores dollars, and shows cedis only as a conversion of them", async () => {
    expect(BASE_CURRENCY).toBe("USD");
    const list = await request(app).get("/api/v1/currencies").expect(200);
    expect(list.body.base).toBe("USD");
    expect(list.body.currencies.map((c: { code: string }) => c.code)).toEqual(["USD", "GHS"]);
    const cardText = (await request(app).get(`/api/v1/products/us-edition-${stamp}`).set("X-Currency", "GHS").expect(200)).body;
    expect(cardText.price).toMatchObject({ baseCurrency: "USD", displayCurrency: "GHS", baseMinor: 1999 });
    const dollars = (await request(app).get(`/api/v1/products/us-edition-${stamp}`).expect(200)).body;
    expect(dollars.price).toMatchObject({ displayCurrency: "USD", baseMinor: 1999, formatted: "$19.99" });
  });

  it("charges flat US shipping and totals in dollars", async () => {
    await buyer("post", "/cart/items").send({ productId, qty: 2 }).expect(201);
    const standard = await place().expect(201);
    expect(standard.body.subtotal.formatted).toBe("$39.98");
    expect(standard.body.shipping.baseMinor).toBe(Number(SHIPPING_MINOR.standard));
    expect(standard.body.total.formatted).toBe("$51.97");
    expect(standard.body.displayCurrency).toBe("USD");
  });

  it("freezes new orders in dollars with a rate of exactly one", async () => {
    const row = await prisma.order.findFirstOrThrow({ where: { userId }, orderBy: { placedAt: "desc" } });
    expect(row).toMatchObject({ displayCurrency: "USD", fxRateScaled: 100_000_000n });
    expect(row.totalMinor).toBe(row.subtotalMinor + row.shippingMinor + 600n);
  });
});

describe("US addresses and phone numbers", () => {
  it("keeps a state, a ZIP code and a second line, and reads them back formatted", async () => {
    await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
    await place({ region: "Texas", postalCode: "78701-1234", line2: "Suite 200" }).expect(201);
    const saved = (await buyer("get", "/me/addresses").expect(200)).body.items;
    const mine = saved.find((a: { postalCode: string | null }) => a.postalCode === "78701-1234");
    expect(mine).toMatchObject({ region: "TX", line2: "Suite 200", phone: "(512) 555-0142" });
    expect(formatAddress(mine)).toBe("1 Congress Ave, Suite 200, Austin, TX 78701-1234");
  });

  it("refuses an address without a valid state or ZIP code", async () => {
    await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
    const region = await place({ region: "Greater Accra" }).expect(400);
    expect(JSON.stringify(region.body)).toContain("Choose a US state");
    const zip = await place({ postalCode: "1234" }).expect(400);
    expect(JSON.stringify(zip.body)).toContain("ZIP code");
    await place({ postalCode: "" }).expect(400);
  });

  it("refuses a Ghana-style or short phone number on an address", async () => {
    const bad = await place({ phone: "0241234567" }).expect(400);
    expect(JSON.stringify(bad.body)).toContain("10-digit US phone number");
    await place({ phone: "555-1234" }).expect(400);
  });

  it("accepts every common way of writing a US number", async () => {
    for (const phone of ["512-555-0142", "5125550142", "1 (512) 555-0142", "+1 512 555 0142"]) {
      await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
      await place({ phone }).expect(201);
    }
    const phones = new Set((await buyer("get", "/me/addresses").expect(200)).body.items.map((a: { phone: string }) => a.phone));
    expect([...phones]).toEqual(["(512) 555-0142"]);
  });
});

describe("payment methods", () => {
  it("offers no Ghana wallets unless an operator turns them on", async () => {
    const saved = process.env["ALLOW_GHS_WALLETS"];
    try {
      delete process.env["ALLOW_GHS_WALLETS"];
      const off = (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods.map((m: { id: string }) => m.id);
      expect(off).toEqual(["flash", "cod"]);
      await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
      const mtn = await buyer("post", "/orders").send({ address, shippingMethod: "standard", paymentMethod: "momo" });
      expect(mtn.status).toBe(400);
      process.env["ALLOW_GHS_WALLETS"] = "true";
      const on = (await request(app).get("/api/v1/payments/methods").expect(200)).body.methods.map((m: { id: string }) => m.id);
      expect(on).toEqual(["mtn", "telecel", "flash", "cod", "momo"]);
    } finally {
      if (saved === undefined) delete process.env["ALLOW_GHS_WALLETS"];
      else process.env["ALLOW_GHS_WALLETS"] = saved;
    }
  });
});

describe("the supplier cost to dollars engine", () => {
  it("passes a dollar cost straight through and converts a foreign one at the stored rate", async () => {
    const usd = await getFx("USD");
    expect(usd?.scaled).toBe(100_000_000n);
    const rule = { ...DEFAULT_RULE, markupBps: 0, fixedMarkupMinor: 0, minProfitMinor: 0, roundToMinor: 1, defaultShippingMinor: 0 };
    const direct = priceOffer({ costMinor: 1000n, currency: "USD", fxScaled: 100_000_000n, fxAt: new Date(), shippingMinor: 0n, now: new Date() }, rule);
    expect(direct.outcome).toBe("OK");
    expect(direct.costBaseMinor).toBe(1000n);
    const euro = priceOffer({ costMinor: 1000n, currency: "EUR", fxScaled: 108_000_000n, fxAt: new Date(), shippingMinor: 0n, now: new Date() }, rule);
    expect(euro.costBaseMinor).toBe(1080n);
    const noRate = priceOffer({ costMinor: 1000n, currency: "EUR", fxScaled: null, fxAt: null, shippingMinor: 0n, now: new Date() }, rule);
    expect(noRate.outcome).toBe("NO_FX");
  });
});

describe("the page's inline script hash", () => {
  it("is the same whether the file uses Unix or Windows line endings", () => {
    const body = "var a = 1;\nvar b = 2;\n";
    const lf = `<html><script>${body}</script></html>`;
    const crlf = `<html><script>${body.replace(/\n/g, "\r\n")}</script></html>`;
    const expected = `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
    expect(inlineScriptHashes(lf)).toEqual([expected]);
    expect(inlineScriptHashes(crlf)).toEqual([expected]);
  });
});
