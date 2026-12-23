import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import type { CategoryNode } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";

const app = createApp();
const SLUG = "vitest-count-cat";

afterAll(async () => {
  await prisma.product.deleteMany({ where: { category: { slug: { startsWith: SLUG } } } });
  await prisma.category.deleteMany({ where: { parentId: { not: null }, slug: { startsWith: SLUG } } });
  await prisma.category.deleteMany({ where: { slug: { startsWith: SLUG } } });
});

/** Walks a cursor-paged product list to its end, as a shopper scrolling the category would. */
async function listedIn(slug: string): Promise<number> {
  let n = 0;
  let cursor: string | null = null;
  do {
    const res = await request(app).get("/api/v1/products").query({ category: slug, limit: 50, ...(cursor ? { cursor } : {}) });
    expect(res.status).toBe(200);
    n += res.body.items.length;
    cursor = res.body.nextCursor;
  } while (cursor);
  return n;
}

describe("category counts", () => {
  it("count what a shopper can buy, include subcategories, and match the category's product list", async () => {
    const seller = await prisma.seller.findFirstOrThrow({ where: { status: "APPROVED", isPlatform: false } });
    const parent = await prisma.category.create({ data: { name: "Vitest Parent", slug: SLUG, sort: 999 } });
    const child = await prisma.category.create({ data: { name: "Vitest Child", slug: `${SLUG}-child`, parentId: parent.id, sort: 999 } });
    const make = (title: string, categoryId: string, status: "ACTIVE" | "DRAFT" | "ARCHIVED") =>
      prisma.product.create({
        data: {
          title, slug: `${SLUG}-${title.toLowerCase().replace(/\s+/g, "-")}`, categoryId, sellerId: seller.id, status, priceMinor: 999n,
          variants: { create: [{ sku: `${SLUG}-${title.replace(/\s+/g, "")}`, name: "Default", stock: 5 }] },
        },
      });
    await make("On sale one", parent.id, "ACTIVE");
    await make("On sale two", child.id, "ACTIVE");
    await make("Draft one", parent.id, "DRAFT");
    await make("Archived one", child.id, "ARCHIVED");

    const res = await request(app).get("/api/v1/categories");
    expect(res.status).toBe(200);
    const node = (res.body.categories as CategoryNode[]).find((c) => c.slug === SLUG)!;
    expect(node.productCount).toBe(2); // the draft and the archived one are not for sale
    expect(node.children.find((c) => c.slug === `${SLUG}-child`)!.productCount).toBe(1);
    expect(await listedIn(SLUG)).toBe(node.productCount);

    expect(await listedIn(`${SLUG}-child`)).toBe(1);

    // the home page offers exactly the categories that have something in them
    const home = await request(app).get("/api/v1/home");
    const offered = (home.body.categories as CategoryNode[]).map((c) => c.slug);
    expect(offered).toEqual((res.body.categories as CategoryNode[]).filter((c) => c.productCount > 0).map((c) => c.slug));
  });
});
