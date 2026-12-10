import { afterAll, describe, expect, it } from "vitest";
import { CATEGORIES, slugify } from "../src/db/catalog.js";
import { DEMO_PHOTOS, NO_PHOTO_URL, categoryIconUrl, demoPhotoUrls } from "../src/db/demoPhotos.js";
import { prisma } from "../src/db/prisma.js";
import { createProduct } from "../src/modules/catalog/products.js";

const items = CATEGORIES.flatMap((c) => c.nouns).map(([name]) => name);

describe("demo catalogue photos", () => {
  it("has a photo for every item the generator can name", () => {
    expect(items.filter((name) => !DEMO_PHOTOS[slugify(name)]?.length)).toEqual([]);
  });

  it("only ever returns photos of the item asked for", () => {
    for (const name of items) {
      const urls = demoPhotoUrls(slugify(name), 7);
      expect(urls.length).toBeGreaterThan(0);
      expect(new Set(urls).size).toBe(urls.length);
      for (const url of urls) expect(url).toContain(`/demo/${slugify(name)}-`);
    }
  });

  it("has an icon for every category", () => {
    for (const c of CATEGORIES) expect(categoryIconUrl(c.slug)).toContain("/demo/");
  });
});

describe("a product added without a photo", () => {
  let id = "";
  afterAll(async () => {
    await prisma.productVariant.deleteMany({ where: { productId: id } });
    await prisma.product.deleteMany({ where: { id } });
  });

  it("shows the 'no photo' picture, never a random one", async () => {
    const [category, seller] = await Promise.all([prisma.category.findFirstOrThrow(), prisma.seller.findFirstOrThrow()]);
    const p = await createProduct({ title: "Photo-less test item", categoryId: category.id, sellerId: seller.id, price: "10.00", freeShipping: false, stock: 1 });
    id = p.id;
    const images = await prisma.productImage.findMany({ where: { productId: id } });
    expect(images.map((i) => i.url)).toEqual([NO_PHOTO_URL]);
  });
});
