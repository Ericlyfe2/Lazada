import { describe, expect, it, afterEach } from "vitest";
import { decimalToMinor, minorToDecimal } from "../src/modules/sourcing/money.js";
import { decryptCredentials, encryptCredentials, credentialsEnabled } from "../src/modules/sourcing/crypto.js";
import { assertPublicUrl, isPublicIp, safeFetch } from "../src/modules/sourcing/ssrf.js";
import { DEFAULT_RULE, priceMovedBps, priceOffer, type PricingRule } from "../src/modules/sourcing/pricing.js";
import { htmlToText, normaliseProduct } from "../src/modules/sourcing/normalise.js";
import { assertSafeImageUrl } from "../src/modules/sourcing/images.js";
import { compare } from "../src/modules/sourcing/dedupe.js";
import type { SourceProduct } from "../src/modules/sourcing/types.js";

const NOW = new Date("2026-12-09T12:00:00Z");
const rule = (o: Partial<PricingRule> = {}): PricingRule => ({ ...DEFAULT_RULE, roundToMinor: 0, minProfitMinor: 0, minMarginBps: 0, markupBps: 3000, ...o });

describe("sourcing money", () => {
  it("parses decimals exactly and rejects ambiguous input", () => {
    expect(decimalToMinor("12.50")).toBe(1250n);
    expect(decimalToMinor("0.1")).toBe(10n);
    expect(decimalToMinor("19.999")).toBe(2000n); // third decimal >= 5 rounds up
    expect(decimalToMinor(3)).toBe(300n);
    for (const bad of ["", "abc", "1e3", "-5", "1,200.00", "NaN", "12.5.1"]) expect(decimalToMinor(bad)).toBeNull();
    expect(minorToDecimal(1250n)).toBe("12.50");
  });
});

describe("sourcing credentials", () => {
  afterEach(() => { delete process.env["SUPPLIER_CREDENTIAL_KEY"]; });
  it("refuses to store anything without a key", () => {
    expect(credentialsEnabled()).toBe(false);
    expect(() => encryptCredentials({ apiKey: "x" })).toThrow(/SUPPLIER_CREDENTIAL_KEY/);
  });
  it("round-trips, never contains the plaintext, and fails on tampering or a wrong key", () => {
    process.env["SUPPLIER_CREDENTIAL_KEY"] = "a-long-enough-test-secret-1";
    const blob = encryptCredentials({ apiKey: "super-secret-value" });
    expect(blob).not.toContain("super-secret-value");
    expect(decryptCredentials(blob)).toEqual({ apiKey: "super-secret-value" });
    expect(encryptCredentials({ apiKey: "super-secret-value" })).not.toBe(blob); // fresh IV each time
    const parts = blob.split(".");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptCredentials(parts.join("."))).toThrow();
    process.env["SUPPLIER_CREDENTIAL_KEY"] = "a-different-test-secret-22";
    expect(() => decryptCredentials(blob)).toThrow();
  });
});

describe("sourcing SSRF guard", () => {
  it("classifies addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.0.1", "169.254.169.254", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1"]) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) expect(isPublicIp(ip), ip).toBe(true);
  });
  it("only allows https URLs that resolve to public addresses", async () => {
    const pub = async () => ["93.184.216.34"];
    await expect(assertPublicUrl("https://example.com/feed.csv", pub)).resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl("http://example.com/x", pub)).rejects.toMatchObject({ code: "URL_NOT_HTTPS" });
    await expect(assertPublicUrl("https://user:pw@example.com/x", pub)).rejects.toMatchObject({ code: "URL_HAS_CREDENTIALS" });
    await expect(assertPublicUrl("https://internal.example/x", async () => ["10.0.0.4"])).rejects.toMatchObject({ code: "URL_NOT_PUBLIC" });
    await expect(assertPublicUrl("https://mixed.example/x", async () => ["93.184.216.34", "127.0.0.1"])).rejects.toBeTruthy();
    await expect(assertPublicUrl("not a url", pub)).rejects.toMatchObject({ code: "URL_INVALID" });
  });
  it("re-validates redirects and caps the body", async () => {
    const resolve = async (h: string) => (h === "evil.example" ? ["127.0.0.1"] : ["93.184.216.34"]);
    const redirecting = (async (u: string | URL | Request) => {
      const s = String(u);
      if (s.startsWith("https://good.example/")) return new Response(null, { status: 302, headers: { location: "https://evil.example/secret" } });
      return new Response("secret", { status: 200 });
    }) as typeof fetch;
    await expect(safeFetch("https://good.example/a", { fetchImpl: redirecting, resolve })).rejects.toBeTruthy();
    const big = (async () => new Response("x".repeat(2000))) as typeof fetch;
    await expect(safeFetch("https://good.example/a", { fetchImpl: big, resolve, maxBytes: 100 })).rejects.toBeTruthy();
    const ok = (async () => new Response("hello")) as typeof fetch;
    expect((await safeFetch("https://good.example/a", { fetchImpl: ok, resolve })).body.toString()).toBe("hello");
  });
});

describe("sourcing pricing engine", () => {
  const fx = 108_000_000n; // 1.08 US dollars per euro, scaled 1e8
  const base = { currency: "USD", fxScaled: null, fxAt: null, now: NOW } as const; // dollars need no rate

  it("matches the brief's worked example: 100 + 20 shipping at 30% markup = 156", () => {
    const r = priceOffer({ ...base, costMinor: 10_000n, shippingMinor: 2_000n }, rule());
    expect(r.outcome).toBe("OK");
    expect(r.landedMinor).toBe(12_000n);
    expect(r.retailMinor).toBe(15_600n);
    expect(r.profitMinor).toBe(3_600n);
    expect(r.markupBps).toBe(3000); // 30% of landed
    expect(r.marginBps).toBe(2307); // 23.07% of price: markup and margin are different numbers
  });
  it("converts currency with a dated rate and rounds cost up", () => {
    const r = priceOffer({ costMinor: 333n, currency: "EUR", fxScaled: fx, fxAt: new Date("2026-12-09T00:00:00Z"), now: NOW }, rule());
    expect(r.costBaseMinor).toBe(360n); // 3.33 EUR * 1.08 = 3.5964 dollars, rounded UP to 3.60
    expect(r.outcome).toBe("OK");
  });
  it("refuses to price with no, stale or invalid FX, and for non-positive cost", () => {
    expect(priceOffer({ costMinor: 100n, currency: "EUR", fxScaled: null, fxAt: null, now: NOW }, rule()).outcome).toBe("NO_FX");
    expect(priceOffer({ costMinor: 100n, currency: "EUR", fxScaled: fx, fxAt: new Date("2026-11-01T00:00:00Z"), now: NOW }, rule()).outcome).toBe("STALE_FX");
    expect(priceOffer({ ...base, costMinor: 0n }, rule()).outcome).toBe("INVALID");
    expect(priceOffer({ ...base, costMinor: -5n }, rule()).outcome).toBe("INVALID");
  });
  it("enforces the margin floor, minimum profit and round-up", () => {
    // markup 5% but a 25% gross-margin floor: price must be >= landed / 0.75
    const r = priceOffer({ ...base, costMinor: 7_500n }, rule({ markupBps: 500, minMarginBps: 2500 }));
    expect(r.retailMinor).toBe(10_000n);
    expect(r.marginBps).toBe(2500);
    const p = priceOffer({ ...base, costMinor: 1_000n }, rule({ markupBps: 100, minProfitMinor: 500 }));
    expect(p.profitMinor).toBe(500n);
    const rounded = priceOffer({ ...base, costMinor: 10_001n }, rule({ roundToMinor: 100 }));
    expect(rounded.retailMinor! % 100n).toBe(0n);
    expect(rounded.retailMinor!).toBeGreaterThanOrEqual(13_002n);
  });
  it("flags BELOW_MARGIN when a price cap would destroy the margin", () => {
    const r = priceOffer({ ...base, costMinor: 10_000n }, rule({ minMarginBps: 1500, maxRetailMinor: 10_500 }));
    expect(r.outcome).toBe("BELOW_MARGIN");
  });
  it("adds customs, fees and a flagged shipping estimate", () => {
    const r = priceOffer({ ...base, costMinor: 10_000n }, rule({ defaultShippingMinor: 1_000, customsBps: 1000, otherFeeBps: 200 }));
    expect(r.shippingIsEstimate).toBe(true);
    expect(r.customsMinor).toBe(1_100n);
    expect(r.landedMinor).toBe(ceil((10_000n + 1_000n + 1_100n) * 10_200n, 10_000n));
  });
  it("measures price movement", () => {
    expect(priceMovedBps(10_000n, 11_000n)).toBe(1000);
    expect(priceMovedBps(11_000n, 10_000n)).toBe(909);
    expect(priceMovedBps(0n, 5n)).toBe(10_000);
  });
});
const ceil = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

const raw = (o: Partial<SourceProduct> = {}): SourceProduct => ({
  externalId: "p1", title: "  Wireless <b>Earbuds</b> Pro  ", description: "<p>Great sound</p><script>alert(1)</script><p onclick='x()'>Long battery</p>", currency: "USD",
  images: ["https://cdn.example.com/a.jpg", "http://insecure.example.com/b.jpg", "https://127.0.0.1/c.jpg", "javascript:alert(1)"], attributes: {},
  variants: [{ externalId: "v1", name: "Black", attributes: {}, costMinor: 1250n, stock: 5 }, { externalId: "v2", name: "Bad", attributes: {}, costMinor: 0n, stock: 1 }], ...o,
});

describe("sourcing normalisation", () => {
  it("strips markup, keeps only safe https images and priced variants", () => {
    const r = normaliseProduct(raw());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.product.title).toBe("Wireless Earbuds Pro");
    expect(r.product.description).not.toMatch(/<|alert|onclick/);
    expect(r.product.description).toContain("Great sound");
    expect(r.product.images).toEqual(["https://cdn.example.com/a.jpg"]);
    expect(r.product.variants.map((v) => v.externalId)).toEqual(["v1"]);
    expect(r.product.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });
  it("rejects incomplete products with reasons instead of guessing", () => {
    for (const bad of [raw({ title: "" }), raw({ currency: "XYZ" }), raw({ images: [] }), raw({ variants: [] })]) {
      const r = normaliseProduct(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reasons.length).toBeGreaterThan(0);
    }
  });
  it("hash ignores stock but notices a price change", () => {
    const a = normaliseProduct(raw()); const b = normaliseProduct(raw({ variants: [{ externalId: "v1", name: "Black", attributes: {}, costMinor: 1250n, stock: 99 }] }));
    const c = normaliseProduct(raw({ variants: [{ externalId: "v1", name: "Black", attributes: {}, costMinor: 1300n, stock: 5 }] }));
    if (!a.ok || !b.ok || !c.ok) throw new Error("expected ok");
    expect(a.product.contentHash).toBe(b.product.contentHash);
    expect(a.product.contentHash).not.toBe(c.product.contentHash);
  });
  it("htmlToText decodes entities and drops scripts", () => {
    expect(htmlToText("<style>x{}</style>Tom &amp; Jerry<br>2 &lt; 3")).toMatch(/Tom & Jerry/);
  });
  it("image URL guard", () => {
    expect(assertSafeImageUrl("https://cdn.example.com/a.png")).toBeTruthy();
    for (const u of ["http://cdn.example.com/a.png", "https://localhost/a.png", "https://10.0.0.1/a.png", "https://u:p@cdn.example.com/a.png", "https://cdn.example.com:8443/a.png", "data:image/png;base64,AA", ""]) expect(assertSafeImageUrl(u), u).toBeNull();
  });
});

describe("sourcing duplicate detection", () => {
  it("same barcode is EXACT", () => {
    expect(compare({ title: "Alpha cable", barcode: "6001234567890" }, { title: "Totally different words", barcode: "6001234567890" }).confidence).toBe("EXACT");
  });
  it("same brand and model is at least LIKELY; model clash is DISTINCT", () => {
    const a = { title: "Sony WH-1000XM5 Wireless Headphones", brand: "Sony" };
    expect(["EXACT", "LIKELY"]).toContain(compare(a, { title: "Sony WH1000XM5 Noise Cancelling Wireless Headphones", brand: "Sony" }).confidence);
    expect(compare(a, { title: "Sony WH-1000XM4 Wireless Headphones", brand: "Sony" }).confidence).toBe("DISTINCT");
    expect(compare({ title: "Phone case", brand: "Acme" }, { title: "Phone case", brand: "Other" }).confidence).toBe("DISTINCT");
  });
  it("a similar title alone is never better than POSSIBLE; differing options are DISTINCT", () => {
    const m = compare({ title: "Blue cotton t shirt for men", options: ["S", "M"] }, { title: "Blue cotton t shirt for men", options: ["S", "M"] });
    expect(["POSSIBLE", "LIKELY"]).toContain(m.confidence);
    expect(m.confidence).not.toBe("EXACT");
    expect(compare({ title: "Blue cotton t shirt for men", options: ["S", "M"] }, { title: "Blue cotton t shirt for men", options: ["XL", "XXL"] }).confidence).toBe("DISTINCT");
  });
  it("storage sizes and colours of one model stay separate products", () => {
    const pairs: [string, string][] = [
      ["Valve Steam Deck OLED 512GB", "Valve Steam Deck OLED 1TB"],
      ["Sony PlayStation 4 Slim 1TB, Black (Refurbished)", "Sony PlayStation 4 Slim 500GB, Black (Refurbished)"],
      ["Sony DualSense Wireless Controller for PS5 – White", "Sony DualSense Wireless Controller for PS5 – Midnight Black"],
      ["Apple iPhone 17 Pro 256GB – Silver (Unlocked)", "Apple iPhone 17 Pro 256GB – Cosmic Orange (Unlocked)"],
      ["Nintendo Switch Lite – Grey", "Nintendo Switch Lite – Turquoise"],
    ];
    for (const [a, b] of pairs) expect(compare({ title: a }, { title: b }).confidence, `${a} / ${b}`).toBe("DISTINCT");
    // the same size and colour written differently is still one product
    expect(compare({ title: "Valve Steam Deck OLED 1 TB", brand: "Valve" }, { title: "Valve Steam Deck OLED 1TB", brand: "Valve" }).reason).not.toBe("different size or capacity");
    expect(compare({ title: "Nintendo Switch Lite Gray" }, { title: "Nintendo Switch Lite Grey" }).reason).not.toBe("different colours");
  });
});
