import { afterAll, describe, expect, it } from "vitest";
import { DEMO_PHOTOS, demoPhotoUrls } from "../src/db/demoPhotos.js";
import { addDrafts, type DraftItem } from "../src/db/drafts.js";
import { ELECTRONICS } from "../src/db/electronics.js";
import { GADGETS } from "../src/db/gadgets.js";
import { GAMING, GAMING_CATEGORY } from "../src/db/gaming.js";
import { PHONES } from "../src/db/phones.js";
import { prisma } from "../src/db/prisma.js";
import { compare } from "../src/modules/sourcing/dedupe.js";

// Photos under CC0 ask for no credit; every other one must carry it.
const CC0 = new Set([
  "iphone-17-lavender", "iphone-17-pro-silver", "iphone-air-cloud-white", "galaxy-s25-ultra",
  "airpods-4-anc", "ipad-pro-11-m5-silver", "ipad-pro-13-m5-space-black",
  "apple-vision-pro-m5", "fujifilm-x100vi-silver",
  "fujifilm-gfx100rf-black", "lumix-l10-silver", "nikon-coolpix-p1100", "instax-wide-evo", "instax-pal-2",
  "canon-eos-r50-kit-black", "fujifilm-x-t30-iii-kit-black", "lumix-zs300-black",
]);
const LISTS: [string, readonly DraftItem[], string[]][] = [
  ["phones", PHONES, ["phones-tablets"]],
  ["gadgets", GADGETS, ["phones-tablets", "electronics", "watches-jewellery", "computers", "gaming"]],
];

describe("the lists do not clash", () => {
  it("has no SKU or slug used twice across lists", () => {
    const all = LISTS.flatMap(([, items]) => items);
    expect(new Set(all.map((i) => i.sku)).size).toBe(all.length);
    expect(new Set(all.map((i) => i.slug)).size).toBe(all.length);
  });

  it("lists no product twice, in any catalogue list", () => {
    const all = [...PHONES, ...GADGETS, ...GAMING, ...ELECTRONICS];
    const same: string[] = [];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) {
        const m = compare(all[i]!, all[j]!);
        if (m.confidence === "EXACT" || m.confidence === "LIKELY") same.push(`${all[i]!.title} = ${all[j]!.title} (${m.reason})`);
      }
    expect(same).toEqual([]);
  });
});

describe.each(LISTS)("%s list", (name, items, categories) => {
  const shop = `${name}-test-shop`;
  const mine = { variants: { some: { sku: { in: items.map((p) => p.sku) } } } };
  afterAll(async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: shop } });
  });

  it("has a registered photo, a price, a known category and a credit where the licence asks", () => {
    for (const p of items) {
      expect(p.photo, p.title).not.toBeNull();
      expect(DEMO_PHOTOS[p.photo!]?.length, p.title).toBeGreaterThan(0);
      expect(p.priceMinor, p.title).toBeGreaterThan(0n);
      expect(categories, p.title).toContain(p.categorySlug);
      expect(p.specs?.["Condition"], p.title).toBe("New");
      if (p.specs?.["Storage"] !== undefined) expect(p.specs["Storage"], p.title).toMatch(/^\d+(GB|TB)$/);
      if (CC0.has(p.photo!)) expect(p.specs?.["Photo credit"], p.title).toBeUndefined();
      else expect(p.specs?.["Photo credit"], p.title).toMatch(/, CC BY(-SA)? \d\.0, via Wikimedia Commons/);
    }
  });

  it("adds them as hidden drafts with no stock and their photo, and adds nothing on a second run", async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: shop } });
    await prisma.seller.create({ data: { name: `${name} test shop`, slug: shop, city: "Austin, TX" } });
    // Gaming is not a seeded category: on live it was made by addDrafts.ts gaming (setUpGaming)
    await prisma.category.upsert({ where: { slug: GAMING_CATEGORY.slug }, update: {}, create: { ...GAMING_CATEGORY, sort: 108 } });
    expect((await addDrafts(prisma, shop, items)).added).toHaveLength(items.length);
    expect((await addDrafts(prisma, shop, items)).added).toHaveLength(0);
    const rows = await prisma.product.findMany({ where: mine, include: { variants: true, images: true, category: true } });
    expect(rows).toHaveLength(items.length);
    for (const r of rows) {
      const p = items.find((x) => x.sku === r.variants[0]!.sku)!;
      expect(r.status).toBe("DRAFT");
      expect(r.variants[0]!.stock).toBe(0);
      expect(r.category?.slug).toBe(p.categorySlug);
      expect(r.images.map((i) => i.url)).toEqual(demoPhotoUrls(p.photo!, 0));
    }
  });
});
