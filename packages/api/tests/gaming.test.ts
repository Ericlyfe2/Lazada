import { afterAll, describe, expect, it } from "vitest";
import { DEMO_PHOTOS, NO_PHOTO_URL, demoPhotoUrls } from "../src/db/demoPhotos.js";
import { addDrafts } from "../src/db/drafts.js";
import { ELECTRONICS } from "../src/db/electronics.js";
import { CONSOLE_SKUS, GAMING, GAMING_CATEGORY, setUpGaming } from "../src/db/gaming.js";
import { prisma } from "../src/db/prisma.js";

const SHOP = "gaming-test-shop";
const skus = [...GAMING, ...ELECTRONICS].map((g) => g.sku);
const mine = { variants: { some: { sku: { in: skus } } } };

describe("gaming gear, flash drives and hard drives", () => {
  afterAll(async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.deleteMany({ where: { slug: SHOP } });
  });

  it("has unique SKUs and slugs, real photos, a price and a capacity on every drive", () => {
    expect(new Set(skus).size).toBe(skus.length);
    expect(new Set(GAMING.map((g) => g.slug)).size).toBe(GAMING.length);
    for (const g of GAMING) {
      if (g.photo !== null) expect(DEMO_PHOTOS[g.photo]?.length, g.title).toBeGreaterThan(0);
      expect(g.priceMinor, g.title).toBeGreaterThan(0n);
      expect(g.specs?.["Condition"], g.title).toBe("New");
      if (g.categorySlug === "electronics") expect(g.specs?.["Capacity"], g.title).toMatch(/^\d+(GB|TB)$/);
    }
  });

  it("covers what shoppers asked for: gamepads, pen drives and hard drives", () => {
    const has = (re: RegExp) => GAMING.filter((g) => re.test(g.title)).length;
    expect(has(/controller|gamepad|joy-con/i)).toBeGreaterThanOrEqual(8);
    expect(has(/flash drive/i)).toBeGreaterThanOrEqual(3);
    expect(has(/hard drive|ssd/i)).toBeGreaterThanOrEqual(3);
  });

  it("credits every photo whose licence asks for it (CC BY and BY-SA), and none that is CC0", () => {
    const cc0 = new Set(["dualsense-cobalt-blue", "dualsense-edge", "xbox-elite-series-2", "seagate-expansion-2tb", "switch-pro-controller", "joy-con-charging-grip"]);
    for (const g of GAMING) {
      if (g.photo === null || cc0.has(g.photo)) continue;
      expect(g.specs?.["Photo credit"], g.title).toMatch(/, CC BY(-SA)? \d\.0, via Wikimedia Commons/);
    }
  });

  it("makes the Gaming category, moves the PlayStations into it, and adds hidden drafts with no stock", async () => {
    await prisma.product.deleteMany({ where: mine });
    await prisma.seller.upsert({ where: { slug: SHOP }, update: {}, create: { name: "Gaming Test Shop", slug: SHOP, city: "Austin, TX" } });
    // the consoles as they were added before Gaming existed: under Electronics
    const electronics = await prisma.category.findUniqueOrThrow({ where: { slug: "electronics" } });
    const consoles = ELECTRONICS.filter((e) => CONSOLE_SKUS.includes(e.sku));
    expect(consoles.length).toBeGreaterThan(0);
    await addDrafts(prisma, SHOP, consoles.map((c) => ({ ...c, categorySlug: "electronics" })));

    const icon = demoPhotoUrls("dualsense-white", 0)[0]!;
    expect((await setUpGaming(prisma, icon)).moved).toBe(consoles.length);
    expect((await setUpGaming(prisma, icon)).moved).toBe(0); // safe to run again
    const gaming = await prisma.category.findUniqueOrThrow({ where: { slug: GAMING_CATEGORY.slug } });
    expect(await prisma.product.count({ where: { variants: { some: { sku: { in: CONSOLE_SKUS } } }, categoryId: gaming.id } })).toBe(consoles.length);
    expect(await prisma.product.count({ where: { variants: { some: { sku: { in: CONSOLE_SKUS } } }, categoryId: electronics.id } })).toBe(0);

    expect((await addDrafts(prisma, SHOP, GAMING)).added).toHaveLength(GAMING.length);
    expect((await addDrafts(prisma, SHOP, GAMING)).added).toHaveLength(0);
    const rows = await prisma.product.findMany({ where: { variants: { some: { sku: { in: GAMING.map((g) => g.sku) } } } }, include: { variants: true, images: true, category: true } });
    expect(rows).toHaveLength(GAMING.length);
    for (const p of rows) {
      const g = GAMING.find((x) => x.sku === p.variants[0]?.sku)!;
      expect(p).toMatchObject({ status: "DRAFT", priceMinor: g.priceMinor, brand: g.brand, category: { slug: g.categorySlug } });
      expect(p.variants.map((v) => v.stock)).toEqual([0]);
      expect(p.images.map((i) => i.url)).toEqual(g.photo === null ? [NO_PHOTO_URL] : demoPhotoUrls(g.photo, 0));
    }
  });

  it("gives an item already on sale its photo once the list has one, and changes nothing else", async () => {
    const pad = GAMING.find((g) => g.sku === "GAM-xbox-controller-carbon-black")!;
    const f310 = GAMING.find((g) => g.sku === "GAM-logitech-f310")!;
    expect(pad.photo).not.toBeNull();
    await prisma.product.deleteMany({ where: mine });
    // as they went live before their photos were found: "No photo yet", then made active with stock
    await addDrafts(prisma, SHOP, [pad, f310].map((g) => ({ ...g, photo: null, specs: { Condition: "New" } })));
    const where = (sku: string) => ({ variants: { some: { sku } } });
    await prisma.product.updateMany({ where: where(pad.sku), data: { status: "ACTIVE" } });
    await prisma.productVariant.update({ where: { sku: pad.sku }, data: { stock: 10 } });
    // the shop put up its own picture for the F310: that is never replaced
    const own = await prisma.product.findFirstOrThrow({ where: where(f310.sku) });
    await prisma.productImage.updateMany({ where: { productId: own.id }, data: { url: "https://example.com/shop-photo.jpg" } });

    expect((await addDrafts(prisma, SHOP, [pad, f310])).photoed).toEqual([pad.title]);
    const p = await prisma.product.findFirstOrThrow({ where: where(pad.sku), include: { images: true, variants: true } });
    expect(p.images.map((i) => i.url)).toEqual(demoPhotoUrls(pad.photo!, 0));
    expect(p).toMatchObject({ status: "ACTIVE", specs: { Condition: "New", "Photo credit": pad.specs!["Photo credit"] } });
    expect(p.variants.map((v) => v.stock)).toEqual([10]);
    expect((await prisma.productImage.findMany({ where: { productId: own.id } })).map((i) => i.url)).toEqual(["https://example.com/shop-photo.jpg"]);
    expect((await addDrafts(prisma, SHOP, [pad, f310])).photoed).toEqual([]); // safe to run again
  });
});
