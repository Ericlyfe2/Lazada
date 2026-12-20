import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_PHOTOS } from "../src/db/demoPhotos.js";
import { addDrafts } from "../src/db/drafts.js";
import { JEWELLERY, jewelleryDrafts, jewellerySku } from "../src/db/jewellery.js";
import { prisma } from "../src/db/prisma.js";

const SHOP = "jewellery-test-shop";
const skus = JEWELLERY.map((j) => jewellerySku(j.item));
const rows = () => prisma.product.findMany({ where: { variants: { some: { sku: { in: skus } } } }, include: { variants: true, images: true, category: true } });
const clean = async () => {
  await prisma.product.deleteMany({ where: { variants: { some: { sku: { in: skus } } } } });
  await prisma.seller.deleteMany({ where: { slug: SHOP } });
};

describe("jewellery list", () => {
  it("has a photo for every item and no repeated names", () => {
    expect(JEWELLERY.filter((j) => !DEMO_PHOTOS[j.item]?.length).map((j) => j.item)).toEqual([]);
    expect(new Set(JEWELLERY.map((j) => j.item)).size).toBe(JEWELLERY.length);
  });

  it("never claims a metal purity or a real gemstone", () => {
    for (const j of JEWELLERY) expect(`${j.title} ${j.shows}`).not.toMatch(/diamond|sapphire|ruby|emerald|amethyst|carat|\d+k\b|solid gold|sterling|genuine|real /i);
  });
});

describe("adding it to a shop", () => {
  beforeAll(async () => { await clean(); await prisma.seller.create({ data: { name: "Jewellery Test Shop", slug: SHOP, city: "Austin, TX" } }); });
  afterAll(clean);

  it("creates hidden, out-of-stock drafts in Watches & Jewellery", async () => {
    expect((await addDrafts(prisma, SHOP, jewelleryDrafts())).added).toHaveLength(JEWELLERY.length);
    const all = await rows();
    expect(all).toHaveLength(JEWELLERY.length);
    for (const p of all) {
      expect(p.status).toBe("DRAFT");
      expect(p.category.slug).toBe("watches-jewellery");
      expect(p.variants.map((v) => v.stock)).toEqual([0]);
      expect(p.images.length).toBeGreaterThan(0);
    }
  });

  it("run again, adds nothing and keeps what the owner changed", async () => {
    const first = (await rows())[0]!;
    await prisma.product.update({ where: { id: first.id }, data: { priceMinor: 12_345n, status: "ACTIVE" } });
    expect((await addDrafts(prisma, SHOP, jewelleryDrafts())).added).toEqual([]);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ priceMinor: 12_345n, status: "ACTIVE" });
  });

  it("refuses a shop that does not exist", async () => {
    await expect(addDrafts(prisma, "no-such-shop", jewelleryDrafts())).rejects.toThrow("No shop called");
  });
});
