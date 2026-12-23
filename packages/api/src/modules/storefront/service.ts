import { COLLECTIONS, type Collection, type DiscoveryCard, type ProductShelf, type RateContext, type StorefrontPayload } from "@lazaada/shared";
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

/** The card's first four tiles that have a picture to show, or two; each tile pictures a different product. */
async function discoveryCard(c: Collection, ctx: RateContext): Promise<DiscoveryCard | null> {
  const found = await Promise.all(c.tiles.map((t) => prisma.product.findMany({
    where: { ...inCategories(t.category ? [t.category] : c.categorySlugs), images: { some: {} }, ...(t.q ? { title: { contains: t.q, mode: "insensitive" as const } } : {}) },
    orderBy: [{ soldCount: "desc" }, { id: "asc" }],
    take: 4,
    include: cardInclude,
  })));
  const used = new Set<string>();
  const tiles: DiscoveryCard["tiles"] = [];
  c.tiles.forEach((t, i) => {
    const product = found[i]!.map((r) => toCard(r, ctx)).find((p) => p.imageUrl && !used.has(p.imageUrl));
    if (!product || tiles.length === 4) return;
    used.add(product.imageUrl!);
    const to = t.category ? `/c/${t.category}` : `/search?collection=${c.key}&q=${encodeURIComponent(t.q!)}`;
    tiles.push({ label: t.label, to, title: product.title, imageUrl: product.imageUrl! });
  });
  if (tiles.length < 2) return null;
  return { key: c.key, title: c.title, to: `/search?collection=${c.key}`, tiles: tiles.slice(0, tiles.length === 4 ? 4 : 2) };
}

/**
 * The home page's collections, every one a real query over products on sale. A shelf with fewer than two products and
 * a discovery card with fewer than two pictures are left out rather than padded.
 */
export async function storefront(ctx: RateContext): Promise<Omit<StorefrontPayload, "rateStale">> {
  const cards = (await Promise.all(COLLECTIONS.map((c) => discoveryCard(c, ctx)))).filter((c) => c !== null).slice(0, 8);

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
  shelf("trending", "Top selling items", "/search?sort=best_selling", trending);
  shelf("popular", "Popular right now", "/search?sort=best_selling", popular);
  shelf("deals", "Deals you don't want to miss", "/search?deals=true", deals);
  shelf("recent", "Recently added", "/search?sort=newest", recent);
  shelf("supplier", "From our suppliers", "/search?seller=lazaada-marketplace&sort=newest", fromSuppliers);
  for (const [key, title, slugs] of [["electronics", "Electronics", ["electronics", "phones-tablets", "computers"]], ["gaming", "Gaming", ["gaming"]], ["fashion", "Fashion", ["fashion", "shoes", "bags"]], ["home", "Home", ["appliances", "kitchen", "furniture-decor"]], ["beauty", "Beauty", ["beauty"]]] as const) {
    shelf(key, title, `/c/${slugs[0]}`, await find(inCategories([...slugs]), [{ soldCount: "desc" }, { id: "asc" }]));
  }

  return { cards, shelves, brands: brandRows.flatMap((b) => (b.brand ? [{ name: b.brand, products: b._count._all }] : [])) };
}
