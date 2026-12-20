import { afterAll, describe, expect, it } from "vitest";
import { DEMO_PHOTOS, NO_PHOTO_URL } from "../src/db/demoPhotos.js";
import { addDrafts } from "../src/db/drafts.js";
import { ELECTRONICS } from "../src/db/electronics.js";
import { prisma } from "../src/db/prisma.js";

const SHOP = "electronics-test-shop";
const skus = ELECTRONICS.map((e) => e.sku);
const mine = { variants: { some: { sku: { in: skus } } } };

describe("consoles and laptops", () => {
  afterAll(async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: SHOP } });
  });

  it("names photos that exist, and says when a console is refurbished", () => {
    for (const e of ELECTRONICS) {
      if (e.photo !== null) expect(DEMO_PHOTOS[e.photo]?.length, e.title).toBeGreaterThan(0);
      expect(/refurbished/i.test(e.title), e.title).toBe(e.specs?.["Condition"] === "Refurbished");
      if (/PlayStation 4/.test(e.title)) expect(e.specs?.["Condition"]).toBe("Refurbished");
    }
    expect(new Set(skus).size).toBe(skus.length);
  });

  it("shows the credit for every photo whose licence asks for one", () => {
    for (const e of ELECTRONICS) if (["ps5-pro", "ps4-slim", "rog-strix-g16"].includes(e.photo ?? "")) expect(e.specs?.["Photo credit"], e.title).toMatch(/CC BY/);
  });

  it("adds hidden, out-of-stock drafts in the right category", async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.upsert({ where: { slug: SHOP }, update: {}, create: { name: "Electronics Test Shop", slug: SHOP, city: "Austin, TX" } });
    expect((await addDrafts(prisma, SHOP, ELECTRONICS)).added).toHaveLength(ELECTRONICS.length);
    const rows = await prisma.product.findMany({ where: mine, include: { variants: true, images: true, category: true } });
    expect(rows).toHaveLength(ELECTRONICS.length);
    for (const p of rows) {
      const e = ELECTRONICS.find((x) => x.sku === p.variants[0]?.sku)!;
      expect(p).toMatchObject({ status: "DRAFT", priceMinor: e.priceMinor, brand: e.brand, category: { slug: e.categorySlug } });
      expect(p.variants.map((v) => v.stock)).toEqual([0]);
      if (e.photo === null) expect(p.images.map((i) => i.url)).toEqual([NO_PHOTO_URL]);
    }
  });
});
