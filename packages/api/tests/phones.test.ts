import { afterAll, describe, expect, it } from "vitest";
import { DEMO_PHOTOS, demoPhotoUrls } from "../src/db/demoPhotos.js";
import { addDrafts } from "../src/db/drafts.js";
import { PHONES } from "../src/db/phones.js";
import { prisma } from "../src/db/prisma.js";

const SHOP = "phones-test-shop";
const mine = { variants: { some: { sku: { in: PHONES.map((p) => p.sku) } } } };
// Photos under CC0 ask for no credit; every other one must carry it.
const cc0 = new Set(["iphone-17-lavender", "iphone-17-pro-silver", "iphone-air-cloud-white", "galaxy-s25-ultra"]);

describe("phones list", () => {
  afterAll(async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: SHOP } });
  });

  it("has unique SKUs and slugs, a registered photo, a price, storage and a credit where the licence asks", () => {
    expect(new Set(PHONES.map((p) => p.sku)).size).toBe(PHONES.length);
    expect(new Set(PHONES.map((p) => p.slug)).size).toBe(PHONES.length);
    for (const p of PHONES) {
      expect(p.photo, p.title).not.toBeNull();
      expect(DEMO_PHOTOS[p.photo!]?.length, p.title).toBeGreaterThan(0);
      expect(p.priceMinor, p.title).toBeGreaterThan(0n);
      expect(p.categorySlug).toBe("phones-tablets");
      expect(p.specs?.["Storage"], p.title).toMatch(/^\d+(GB|TB)$/);
      if (cc0.has(p.photo!)) expect(p.specs?.["Photo credit"], p.title).toBeUndefined();
      else expect(p.specs?.["Photo credit"], p.title).toMatch(/, CC BY(-SA)? \d\.0, via Wikimedia Commons/);
    }
  });

  it("adds them as hidden drafts with no stock and their photo, and adds nothing on a second run", async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: SHOP } });
    await prisma.seller.create({ data: { name: "Phone Test Shop", slug: SHOP, city: "Austin, TX" } });
    try {
      expect((await addDrafts(prisma, SHOP, PHONES)).added).toHaveLength(PHONES.length);
      expect((await addDrafts(prisma, SHOP, PHONES)).added).toHaveLength(0);
      const rows = await prisma.product.findMany({ where: mine, include: { variants: true, images: true, category: true } });
      expect(rows).toHaveLength(PHONES.length);
      for (const r of rows) {
        const p = PHONES.find((x) => x.sku === r.variants[0]!.sku)!;
        expect(r.status).toBe("DRAFT");
        expect(r.variants[0]!.stock).toBe(0);
        expect(r.category?.slug).toBe("phones-tablets");
        expect(r.images.map((i) => i.url)).toEqual(demoPhotoUrls(p.photo!, 0));
      }
    } finally {
      await prisma.product.deleteMany({ where: mine });
      await prisma.seller.deleteMany({ where: { slug: SHOP } });
    }
  });
});
