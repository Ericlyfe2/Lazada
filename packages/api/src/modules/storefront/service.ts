import { COLLECTIONS, type DiscoveryCard, type ProductShelf, type RateContext, type StorefrontPayload } from "@lazaada/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { cardInclude, toCard, type CardRow } from "../products/mapper.js";
import { bestSellers } from "./sales.js";

const SHELF = 10;
const live: Prisma.ProductWhereInput = { status: "ACTIVE", seller: { status: "APPROVED" } };
const inCategories = (slugs: string[]): Prisma.ProductWhereInput => ({ ...live, category: { OR: [{ slug: { in: slugs } }, { parent: { slug: { in: slugs } } }] } });
const find = (where: Prisma.ProductWhereInput, orderBy: Prisma.ProductOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "asc" }]): Promise<CardRow[]> =>
  prisma.product.findMany({ where, orderBy, take: SHELF, include: cardInclude });
const ranked = async (ids: string[]): Promise<CardRow[]> => {
  const rows = await prisma.product.findMany({ where: { ...live, id: { in: ids } }, include: cardInclude });
  const at = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0)).slice(0, SHELF);
};

/**
 * The home page's collections, every one a real query over products on sale. A shelf with fewer than two products and
 * a discovery card with fewer than two pictures are left out rather than padded.
 */
export async function storefront(ctx: RateContext): Promise<Omit<StorefrontPayload, "rateStale">> {
  const cards: DiscoveryCard[] = [];
  for (const c of COLLECTIONS) {
    if (cards.length === 8) break;
    const rows = await prisma.product.findMany({ where: { ...inCategories(c.categorySlugs), images: { some: {} } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 4, include: cardInclude });
    const tiles = rows.map((r) => toCard(r, ctx)).filter((p) => p.imageUrl).map((p) => ({ slug: p.slug, title: p.title, imageUrl: p.imageUrl! }));
    if (tiles.length >= 2) cards.push({ key: c.key, title: c.title, to: `/search?collection=${c.key}`, tiles: tiles.slice(0, tiles.length >= 4 ? 4 : 2) });
  }

  const [trending, popular, deals, recent, fromSuppliers, brandRows] = await Promise.all([
    bestSellers(40, { sinceDays: 14 }).then(ranked),
    bestSellers(40).then(ranked),
    find({ ...live, compareAtMinor: { gt: prisma.product.fields.priceMinor } }, [{ soldCount: "desc" }, { id: "asc" }]),
    find(live),
    find({ ...live, source: "SOURCED" }),
    prisma.product.groupBy({ by: ["brand"], where: { ...live, brand: { not: null } }, _count: { _all: true }, orderBy: [{ _count: { brand: "desc" } }, { brand: "asc" }], take: 16 }),
  ]);

  const shelves: ProductShelf[] = [];
  const shelf = (key: string, title: string, to: string, rows: CardRow[]) => {
    if (rows.length >= 2) shelves.push({ key, title, to, items: rows.map((r) => toCard(r, ctx)) });
  };
  shelf("trending", "Trending this fortnight", "/search?sort=best_selling", trending);
  shelf("popular", "Popular in Ghana", "/search?sort=best_selling", popular);
  shelf("deals", "Deals", "/search?deals=true", deals);
  shelf("recent", "Recently added", "/search?sort=newest", recent);
  shelf("supplier", "From our suppliers", "/search?seller=lazaada-marketplace&sort=newest", fromSuppliers);
  for (const [key, title, slugs] of [["electronics", "Electronics", ["electronics", "phones-tablets", "computers"]], ["fashion", "Fashion", ["fashion", "shoes", "bags"]], ["home", "Home", ["appliances", "kitchen", "furniture-decor"]], ["beauty", "Beauty", ["beauty"]]] as const) {
    shelf(key, title, `/c/${slugs[0]}`, await find(inCategories([...slugs]), [{ soldCount: "desc" }, { id: "asc" }]));
  }

  return { cards, shelves, brands: brandRows.flatMap((b) => (b.brand ? [{ name: b.brand, products: b._count._all }] : [])) };
}
