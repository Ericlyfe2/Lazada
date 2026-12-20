import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_PHOTOS, NO_PHOTO_URL } from "../src/db/demoPhotos.js";
import { addDrafts } from "../src/db/drafts.js";
import { ELECTRONICS } from "../src/db/electronics.js";
import { jewelleryDrafts } from "../src/db/jewellery.js";
import { prisma } from "../src/db/prisma.js";
import { COMPETITORS, RESEARCH, recordResearch } from "../src/db/research.js";

const SHOP = "research-test-shop";
const skus = RESEARCH.map((r) => r.sku);
const mine = { variants: { some: { sku: { in: skus } } } };
const bySku = (sku: string) => prisma.product.findFirstOrThrow({ where: { variants: { some: { sku } } }, include: { pricing: true, images: true } });

describe("price and picture research", () => {
  beforeAll(async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.upsert({ where: { slug: SHOP }, update: {}, create: { name: "Research Test Shop", slug: SHOP, city: "Austin, TX" } });
    await addDrafts(prisma, SHOP, [...ELECTRONICS, ...jewelleryDrafts()]);
  });
  afterAll(async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: SHOP } });
    await prisma.$disconnect();
  });

  it("covers all 36 items with a picture each, none of them the 'no photo' one", () => {
    expect(RESEARCH).toHaveLength(36);
    expect(RESEARCH.filter((r) => !DEMO_PHOTOS[r.photo]?.length).map((r) => r.sku)).toEqual([]);
    expect(ELECTRONICS.filter((e) => !COMPETITORS[e.sku])).toEqual([]);
  });

  it("records competitor prices as references, with no supplier cost and nothing verified", async () => {
    // one product still has the placeholder, as the live ones added earlier do
    const stale = await bySku("ELC-hp-hyperx-omen-15-5070");
    await prisma.productImage.updateMany({ where: { productId: stale.id }, data: { url: NO_PHOTO_URL } });
    const r = await recordResearch(prisma);
    expect(r).toMatchObject({ recorded: 36, kept: 0, pictures: 1, missing: 0, hidden: 0 });
    const hp = await bySku("ELC-hp-hyperx-omen-15-5070");
    expect(hp.pricing).toMatchObject({ competitorPriceMinor: 238_900n, supplierCostMinor: null, costVerifiedAt: null, imageStatus: "GENERIC" });
    expect(hp.images[0]!.url).toContain("hp-omen-15-illustration");
    const ps4 = await bySku("ELC-ps4-slim-500gb-refurbished");
    expect(ps4.pricing!.competitorPageDate?.toISOString().slice(0, 10)).toBe("2026-11-01");
    expect(ps4.pricing!.competitorCheckedAt?.toISOString().slice(0, 10)).toBe("2026-12-20");
    expect(ps4.pricing!.imageStatus).toBe("EXACT");
  });

  it("does not overwrite what the owner changed, and takes unverified items off sale only when asked", async () => {
    const hp = await bySku("ELC-hp-hyperx-omen-15-5070");
    await prisma.productPricing.update({ where: { productId: hp.id }, data: { supplierCostMinor: 100_000n, costVerifiedAt: new Date() } });
    const other = await bySku("ELC-ps5-pro-2tb");
    await prisma.product.updateMany({ where: { id: { in: [hp.id, other.id] } }, data: { status: "ACTIVE" } });
    expect(await recordResearch(prisma)).toMatchObject({ recorded: 0, kept: 36, hidden: 0 });
    expect(await recordResearch(prisma, { unpublishUnverified: true })).toMatchObject({ hidden: 1 });
    expect((await bySku("ELC-hp-hyperx-omen-15-5070")).status).toBe("ACTIVE");
    expect((await bySku("ELC-ps5-pro-2tb")).status).toBe("DRAFT");
    expect((await bySku("ELC-hp-hyperx-omen-15-5070")).pricing!.supplierCostMinor).toBe(100_000n);
  });
});
