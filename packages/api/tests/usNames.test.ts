import { afterAll, describe, expect, it } from "vitest";
import { SELLERS } from "../src/db/catalog.js";
import { demoPhotoUrls } from "../src/db/demoPhotos.js";
import { prisma } from "../src/db/prisma.js";
import { SHOP_RENAMES, renameToUs, usSlug, usTitle } from "../src/db/usNames.js";

const TAG = `vitest-us-${Date.now()}`;

describe("renaming the Ghana catalogue to the US one", () => {
  afterAll(async () => {
    await prisma.product.deleteMany({ where: { slug: { contains: TAG } } });
    await prisma.seller.deleteMany({ where: { slug: { contains: TAG } } });
  });

  it("maps every old shop to the US shop that replaced it", () => {
    expect(SHOP_RENAMES).toHaveLength(SELLERS.length);
    expect(SHOP_RENAMES.find((r) => r.oldSlug === "adinkra-fashion-house")).toMatchObject({ name: "Heritage Fashion House", slug: "heritage-fashion-house", city: "Atlanta, GA" });
    expect(SHOP_RENAMES.find((r) => r.oldSlug === "kumasi-tech-hub")).toMatchObject({ slug: "brooklyn-tech-hub", city: "Brooklyn, NY" });
  });

  it("swaps product names and keeps the link's unique tail", () => {
    expect(usTitle("Pro Gari 5kg #543")).toBe("Pro Tapioca Flour 10lb #543");
    expect(usTitle("Travel Kente Print Shirt #376")).toBe("Travel Patterned Shirt #376");
    expect(usTitle('Elite Android Tablet 10" #62')).toBe('Elite Android Tablet 10" #62');
    expect(usSlug("pro-gari-5kg-543-s-543", "Pro Gari 5kg #543", "Pro Tapioca Flour 10lb #543")).toBe("pro-tapioca-flour-10lb-543-s-543");
    expect(usSlug("made-by-hand", "Pro Gari 5kg #543", "Pro Tapioca Flour 10lb #543")).toBeNull();
  });

  it("renames products and Ghana cities, rewrites only generated descriptions, and does nothing the second time", async () => {
    const category = await prisma.category.findFirstOrThrow({ where: { slug: "groceries" } });
    const shop = await prisma.seller.create({ data: { name: `Shop ${TAG}`, slug: `shop-${TAG}`, city: "Accra" } });
    const made = await prisma.product.create({ data: { sellerId: shop.id, categoryId: category.id, title: "Pro Gari 5kg #1", slug: `pro-gari-5kg-1-${TAG}`, description: `Pro Gari 5kg #1 from Shop ${TAG}. Genuine quality, shipped from Accra.`, priceMinor: 500n,
      images: { create: [{ url: "https://br-tiny-thunder-aq0xn1qb.storage.c-8.us-east-1.aws.neon.tech/product-images/demo/gari-5kg-39bbd655.jpg", sort: 0 }] } } });
    const typed = await prisma.product.create({ data: { sellerId: shop.id, categoryId: category.id, title: "Jollof Rice Spice Mix", slug: `jollof-${TAG}`, description: "My own words.", priceMinor: 500n } });

    const first = await renameToUs(prisma);
    expect(first.cities).toBeGreaterThanOrEqual(1);
    expect((await prisma.seller.findUniqueOrThrow({ where: { id: shop.id } })).city).toBe("Austin, TX");
    expect(await prisma.product.findUniqueOrThrow({ where: { id: made.id } })).toMatchObject({
      title: "Pro Tapioca Flour 10lb #1", slug: `pro-tapioca-flour-10lb-1-${TAG}`, description: `Pro Tapioca Flour 10lb #1 from Shop ${TAG}. Genuine quality, ships from Austin, TX.`,
    });
    // The old gari photo was replaced by a flour photo, so the product points at the new picture.
    expect((await prisma.productImage.findMany({ where: { productId: made.id } })).map((i) => i.url)).toEqual(demoPhotoUrls("gari-5kg", 0));
    expect(first.photos).toBeGreaterThanOrEqual(1);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: typed.id } })).toMatchObject({ title: "All-Purpose Spice Mix", description: "My own words." });

    expect(await renameToUs(prisma)).toMatchObject({ shops: 0, cities: 0, titles: 0, slugs: 0, descriptions: 0, photos: 0 });
  });

  it("changes nothing when a US shop with the new name already exists", async () => {
    // The seed already has Midtown Bags, so an old Kejetia Bags cannot take its link.
    const old = await prisma.seller.create({ data: { name: "Kejetia Bags", slug: "kejetia-bags", city: "Kumasi" } });
    try {
      await expect(renameToUs(prisma)).rejects.toThrow(/midtown-bags already exists/);
      expect((await prisma.seller.findUniqueOrThrow({ where: { id: old.id } })).city).toBe("Kumasi");
    } finally {
      await prisma.seller.delete({ where: { id: old.id } });
    }
  });
});
