import { CATALOGUE_GROUPS, CATALOGUE_TARGET } from "@lazaada/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";

/**
 * What counts towards the catalogue target: one canonical product on sale, with a picture, backed by at least one active
 * offer from a supplier an admin has verified (and not paused). Drafts, seller listings and demo items never count.
 */
async function verifiedProductIds(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT p.id FROM products p
    JOIN product_variants v ON v.product_id = p.id
    JOIN supplier_offers o ON o.product_variant_id = v.id AND o.active
    JOIN supplier_variants sv ON sv.id = o.supplier_variant_id
    JOIN supplier_products sp ON sp.id = sv.supplier_product_id
    JOIN suppliers s ON s.id = sp.supplier_id AND s.verification = 'VERIFIED' AND NOT s.paused
    WHERE p.status = 'ACTIVE' AND p.source = 'SOURCED' AND EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = p.id)`;
  return rows.map((r) => r.id);
}

/** Items made by the demo generator (src/db/catalog.ts): made-up titles, random prices and one stock photo per item type. Their SKUs give them away. */
export const DEMO_PRODUCT: Prisma.ProductWhereInput = { variants: { some: { OR: [{ sku: { startsWith: "SKU-s-" } }, { sku: { startsWith: "SKU-d" } }] } } };

export interface CatalogueProgress {
  target: number;
  verified: number;
  shortfall: number;
  groups: { key: string; label: string; target: number; verified: number }[];
}

export async function catalogueProgress(): Promise<CatalogueProgress> {
  const ids = await verifiedProductIds();
  const counts = ids.length ? await prisma.product.groupBy({ by: ["categoryId"], where: { id: { in: ids } }, _count: { _all: true } }) : [];
  const cats = await prisma.category.findMany({ select: { id: true, slug: true, parent: { select: { slug: true } } } });
  const slugOf = new Map(cats.map((c) => [c.id, c.parent?.slug ?? c.slug]));
  const known = new Set(CATALOGUE_GROUPS.flatMap((g) => g.categorySlugs));
  const groups = CATALOGUE_GROUPS.map((g) => ({
    key: g.key, label: g.label, target: g.target,
    verified: counts.reduce((n, c) => {
      const slug = slugOf.get(c.categoryId) ?? "other";
      return g.categorySlugs.includes(slug) || (g.key === "other" && !known.has(slug)) ? n + c._count._all : n;
    }, 0),
  }));
  return { target: CATALOGUE_TARGET, verified: ids.length, shortfall: Math.max(0, CATALOGUE_TARGET - ids.length), groups };
}

export interface CatalogueAudit extends CatalogueProgress {
  products: { onSale: number; sellerListed: number; sourced: number; demo: number };
  quality: Record<"noImage" | "placeholderImage" | "noDescription" | "noBrand" | "outOfStock" | "duplicateTitles", number>;
  suppliers: { total: number; verified: number; connected: number };
}

/** Honest counts about what is on sale, including the demo items that must not be mistaken for real stock. */
export async function catalogueAudit(): Promise<CatalogueAudit> {
  const on: Prisma.ProductWhereInput = { status: "ACTIVE", seller: { status: "APPROVED" } };
  const [onSale, sourced, demo, noImage, placeholder, noDescription, noBrand, outOfStock, dupes, suppliers, verified, connected, progress] = await Promise.all([
    prisma.product.count({ where: on }),
    prisma.product.count({ where: { ...on, source: "SOURCED" } }),
    prisma.product.count({ where: { ...on, ...DEMO_PRODUCT } }),
    prisma.product.count({ where: { ...on, images: { none: {} } } }),
    prisma.product.count({ where: { ...on, images: { some: { OR: [{ url: { contains: "picsum.photos" } }, { url: { contains: "unsplash.com" } }, { url: { contains: "/no-photo-" } }] } } } }),
    prisma.product.count({ where: { ...on, description: "" } }),
    prisma.product.count({ where: { ...on, brand: null } }),
    prisma.product.count({ where: { ...on, variants: { none: { stock: { gt: 0 } } } } }),
    prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM (SELECT lower(title) FROM products WHERE status = 'ACTIVE' GROUP BY lower(title) HAVING COUNT(*) > 1) t`,
    prisma.supplier.count(),
    prisma.supplier.count({ where: { verification: "VERIFIED" } }),
    prisma.supplier.count({ where: { connection: "CONNECTED" } }),
    catalogueProgress(),
  ]);
  return {
    ...progress,
    products: { onSale, sellerListed: onSale - sourced, sourced, demo },
    quality: { noImage, placeholderImage: placeholder, noDescription, noBrand, outOfStock, duplicateTitles: Number(dupes[0]?.n ?? 0n) },
    suppliers: { total: suppliers, verified, connected },
  };
}
