import { Prisma } from "@prisma/client";
import { COLLECTIONS, isPlaceholderEmail, toMoney, type CategoryNode, type Page, type ProductCard, type ProductDetail, type ProductsQuery, type RateContext } from "@lazaada/shared";
import { createHash } from "node:crypto";
import { bestSellers } from "../storefront/sales.js";
import { prisma } from "../../db/prisma.js";
import { cacheGet, cacheSet, feedVersion } from "../../db/redis.js";
import { AppError } from "../../lib/errors.js";
import { sourcedDeliverySpecs } from "../sourcing/delivery.js";
import { cardFromRaw, cardInclude, toCard, toRaw, toSeller, type RawCard } from "./mapper.js";

interface Cursor {
  v: string;
  id: string;
}
const encode = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decode(s: string): Cursor {
  try {
    const c: unknown = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    if (c && typeof c === "object" && "v" in c && "id" in c && typeof c.v === "string" && typeof c.id === "string") {
      return { v: c.v, id: c.id };
    }
  } catch {
    /* fallthrough */
  }
  throw new AppError(400, "CURSOR_INVALID", "Invalid cursor");
}

async function searchIds(q: string): Promise<string[]> {
  const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM products p
    WHERE p.status = 'ACTIVE'
      AND (to_tsvector('simple', p.title) @@ plainto_tsquery('simple', ${q}) OR p.title ILIKE ${like} OR p.brand ILIKE ${like} OR p.model ILIKE ${like}
        OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.sku ILIKE ${q.replace(/[\\%_]/g, "\\$&") + "%"}))
    LIMIT 2000`;
  return rows.map((r) => r.id);
}

interface RawPage {
  items: RawCard[];
  nextCursor: string | null;
}

const FEED_TTL_SECONDS = 60;

async function fetchRawPage(query: ProductsQuery): Promise<RawPage> {
  const and: Prisma.ProductWhereInput[] = [{ status: "ACTIVE", seller: { status: "APPROVED" } }];

  if (query.category) {
    const cat = await prisma.category.findUnique({
      where: { slug: query.category },
      include: { children: { select: { id: true } } },
    });
    if (!cat) return { items: [], nextCursor: null };
    and.push({ categoryId: { in: [cat.id, ...cat.children.map((c) => c.id)] } });
  }
  if (query.collection) {
    const col = COLLECTIONS.find((c) => c.key === query.collection);
    if (!col) return { items: [], nextCursor: null };
    and.push({ category: { OR: [{ slug: { in: col.categorySlugs } }, { parent: { slug: { in: col.categorySlugs } } }] } });
  }
  if (query.q) and.push({ id: { in: await searchIds(query.q) } });
  if (query.brand) and.push({ brand: { equals: query.brand, mode: "insensitive" } });
  if (query.inStock === "true") and.push({ variants: { some: { stock: { gt: 0 } } } });
  if (query.deals === "true") and.push({ compareAtMinor: { gt: prisma.product.fields.priceMinor } });
  if (query.slugs) and.push({ slug: { in: query.slugs.split(",").slice(0, 24) } });
  if (query.minPrice !== undefined) and.push({ priceMinor: { gte: BigInt(query.minPrice) } });
  if (query.maxPrice !== undefined) and.push({ priceMinor: { lte: BigInt(query.maxPrice) } });
  if (query.mall === "true") and.push({ seller: { isMall: true } });
  if (query.seller) and.push({ seller: { slug: query.seller } });

  const sort = query.sort === "relevance" ? "sold" : query.sort;
  // Best selling is counted from real orders, so it is one ranked page rather than a cursor over a column.
  if (sort === "best_selling") {
    const ranked = await bestSellers(200);
    const rows = await prisma.product.findMany({ where: { AND: [...and, { id: { in: ranked } }] }, include: cardInclude });
    const order = new Map(ranked.map((id, i) => [id, i]));
    rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const start = query.cursor ? Number(decode(query.cursor).v) || 0 : 0;
    const next = start + query.limit < rows.length ? encode({ v: String(start + query.limit), id: "" }) : null;
    return { items: rows.slice(start, start + query.limit).map(toRaw), nextCursor: next };
  }
  let orderBy: Prisma.ProductOrderByWithRelationInput[];
  let cursorKey: (r: { soldCount: number; priceMinor: bigint; createdAt: Date; id: string }) => string;

  if (query.cursor) {
    const c = decode(query.cursor);
    if (sort === "sold") {
      const v = Number(c.v);
      and.push({ OR: [{ soldCount: { lt: v } }, { soldCount: v, id: { gt: c.id } }] });
    } else if (sort === "price_asc") {
      const v = BigInt(c.v);
      and.push({ OR: [{ priceMinor: { gt: v } }, { priceMinor: v, id: { gt: c.id } }] });
    } else if (sort === "price_desc") {
      const v = BigInt(c.v);
      and.push({ OR: [{ priceMinor: { lt: v } }, { priceMinor: v, id: { gt: c.id } }] });
    } else {
      const v = new Date(c.v);
      and.push({ OR: [{ createdAt: { lt: v } }, { createdAt: v, id: { gt: c.id } }] });
    }
  }
  switch (sort) {
    case "price_asc":
      orderBy = [{ priceMinor: "asc" }, { id: "asc" }];
      cursorKey = (r) => r.priceMinor.toString();
      break;
    case "price_desc":
      orderBy = [{ priceMinor: "desc" }, { id: "asc" }];
      cursorKey = (r) => r.priceMinor.toString();
      break;
    case "newest":
      orderBy = [{ createdAt: "desc" }, { id: "asc" }];
      cursorKey = (r) => r.createdAt.toISOString();
      break;
    default:
      orderBy = [{ soldCount: "desc" }, { id: "asc" }];
      cursorKey = (r) => String(r.soldCount);
  }

  const rows = await prisma.product.findMany({
    where: { AND: and },
    orderBy,
    take: query.limit + 1,
    include: cardInclude,
  });
  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map(toRaw),
    nextCursor: hasMore && last ? encode({ v: cursorKey(last), id: last.id }) : null,
  };
}

/**
 * Cached feed page. Only currency-independent data is cached (money stays in base
 * minor units), so one entry serves every shopper; prices are US dollars.
 */
export async function listProductsCached(
  query: ProductsQuery,
  ctx: RateContext,
): Promise<{ page: Page<ProductCard>; hit: boolean }> {
  const normalized = JSON.stringify([query.q, query.category, query.collection, query.brand, query.inStock, query.deals, query.slugs, query.minPrice, query.maxPrice, query.mall, query.seller, query.sort, query.cursor, query.limit]);
  const key = `feed:${await feedVersion()}:${createHash("sha1").update(normalized).digest("hex")}`;
  const cached = await cacheGet(key);
  let raw: RawPage;
  let hit = false;
  if (cached) {
    raw = JSON.parse(cached) as RawPage;
    hit = true;
  } else {
    raw = await fetchRawPage(query);
    await cacheSet(key, JSON.stringify(raw), FEED_TTL_SECONDS);
  }
  return { page: { items: raw.items.map((r) => cardFromRaw(r, ctx)), nextCursor: raw.nextCursor, rateStale: false }, hit };
}

export async function listProducts(query: ProductsQuery, ctx: RateContext): Promise<Page<ProductCard>> {
  return (await listProductsCached(query, ctx)).page;
}

/** Related: same category. Similar: same brand, or a close price in the same category when there is no brand. */
export async function relatedProducts(slug: string, ctx: RateContext): Promise<{ related: ProductCard[]; similar: ProductCard[] }> {
  const row = await prisma.product.findUnique({ where: { slug }, select: { id: true, categoryId: true, brand: true, priceMinor: true, status: true } });
  if (!row || row.status !== "ACTIVE") throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  const live: Prisma.ProductWhereInput = { status: "ACTIVE", seller: { status: "APPROVED" } };
  const related = await prisma.product.findMany({ where: { ...live, categoryId: row.categoryId, id: { not: row.id } }, orderBy: [{ soldCount: "desc" }, { id: "asc" }], take: 8, include: cardInclude });
  const skip = [row.id, ...related.map((r) => r.id)];
  const similar = await prisma.product.findMany({
    where: { ...live, id: { notIn: skip }, ...(row.brand ? { brand: row.brand } : { categoryId: row.categoryId, priceMinor: { gte: (row.priceMinor * 7n) / 10n, lte: (row.priceMinor * 13n) / 10n } }) },
    orderBy: [{ soldCount: "desc" }, { id: "asc" }], take: 8, include: cardInclude,
  });
  return { related: related.map((r) => toCard(r, ctx)), similar: similar.map((r) => toCard(r, ctx)) };
}

export async function getProductDetail(slug: string, ctx: RateContext): Promise<ProductDetail> {
  const row = await prisma.product.findUnique({
    where: { slug },
    include: {
      ...cardInclude,
      images: { orderBy: { sort: "asc" } },
      variants: { orderBy: { sku: "asc" } },
      category: true,
      pricing: { select: { imageStatus: true } },
      reviews: { orderBy: { createdAt: "desc" }, take: 5, include: { user: { select: { email: true } } } },
    },
  });
  if (!row || row.status !== "ACTIVE" || row.seller.status !== "APPROVED") throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  const agg = await prisma.review.aggregate({ where: { productId: row.id }, _avg: { rating: true }, _count: true });
  const card = toCard(row, ctx);
  const specs = row.specs && typeof row.specs === "object" && !Array.isArray(row.specs) ? Object.entries(row.specs).filter((e): e is [string, string] => typeof e[1] === "string") : [];
  return {
    ...card,
    brand: row.brand,
    model: row.model,
    category: { name: row.category.name, slug: row.category.slug },
    description: row.description,
    images: row.images.map((i) => i.url),
    variants: row.variants.map((v) => ({
      id: v.id,
      name: v.name,
      sku: v.sku,
      price: toMoney(row.priceMinor + v.priceDeltaMinor, ctx),
      stock: v.stock,
    })),
    specs: [
      { label: "Category", value: row.category.name },
      ...(row.brand ? [{ label: "Brand", value: row.brand }] : []),
      ...(row.model ? [{ label: "Model", value: row.model }] : []),
      ...specs.map(([label, value]) => ({ label, value })),
      ...(row.pricing?.imageStatus === "GENERIC" ? [{ label: "Picture", value: "Illustrative: not a photo of this exact item" }] : []),
      { label: "Sold by", value: row.seller.name },
      // a sourced product ships from its supplier, so only what the supplier has stated is shown
      ...(row.source === "SOURCED" ? await sourcedDeliverySpecs(row.id) : [{ label: "Ships from", value: row.seller.city }]),
      { label: "Shipping", value: row.freeShipping ? "Free" : "Calculated at checkout" },
    ],
    reviewSummary: {
      average: agg._avg.rating ?? 0,
      count: agg._count,
      latest: row.reviews.map((r) => ({
        id: r.id,
        rating: r.rating,
        body: r.body,
        createdAt: r.createdAt.toISOString(),
        author: (isPlaceholderEmail(r.user.email) ? "user" : (r.user.email.split("@")[0] ?? "user").slice(0, 3)) + "***",
      })),
    },
    seller: toSeller(row.seller),
    rateStale: false,
  };
}

/** Every category with the number of products a shopper can buy in it, its subcategories included (as filtering by it does). */
export async function categoryTree(): Promise<CategoryNode[]> {
  const [rows, counts] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ sort: "asc" }, { name: "asc" }] }),
    prisma.product.groupBy({ by: ["categoryId"], where: { status: "ACTIVE", seller: { status: "APPROVED" } }, _count: { _all: true } }),
  ]);
  const own = new Map(counts.map((c) => [c.categoryId, c._count._all]));
  const byParent = new Map<string | null, typeof rows>();
  for (const r of rows) byParent.set(r.parentId, [...(byParent.get(r.parentId) ?? []), r]);
  const build = (parentId: string | null): CategoryNode[] =>
    (byParent.get(parentId) ?? []).map((c) => {
      const children = build(c.id);
      return { id: c.id, name: c.name, slug: c.slug, iconUrl: c.iconUrl, productCount: (own.get(c.id) ?? 0) + children.reduce((n, k) => n + k.productCount, 0), children };
    });
  return build(null);
}
