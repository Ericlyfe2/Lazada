import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";

const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

/**
 * A supplier category path ("Home > Lighting > Desk lamps") becomes one of our categories: first an explicit mapping an
 * admin made, otherwise an exact name/slug match on any segment (last first). Anything else is "unmapped" and the product
 * waits for review. Nothing is guessed, and nothing is published into a category on a fuzzy match.
 */
export async function resolveCategory(supplierId: string, path: string | null | undefined): Promise<{ categoryId: string; via: "map" | "auto" } | null> {
  if (!path || !path.trim()) return null;
  const key = path.trim();
  const mapped = await prisma.supplierCategoryMap.findUnique({ where: { supplierId_externalCategory: { supplierId, externalCategory: key } } });
  if (mapped) return { categoryId: mapped.categoryId, via: "map" };
  const cats = await prisma.category.findMany({ select: { id: true, name: true, slug: true } });
  const segs = key.split(/\s*[>/|]\s*/).filter(Boolean).reverse();
  for (const seg of segs) {
    const n = norm(seg);
    const hit = cats.find((c) => norm(c.name) === n || c.slug === n.replace(/ /g, "-"));
    if (hit) return { categoryId: hit.id, via: "auto" };
  }
  return null;
}

export async function setCategoryMap(supplierId: string, externalCategory: string, categoryId: string): Promise<void> {
  if (!(await prisma.category.findUnique({ where: { id: categoryId }, select: { id: true } }))) throw new AppError(404, "CATEGORY_NOT_FOUND", "That category does not exist");
  await prisma.supplierCategoryMap.upsert({
    where: { supplierId_externalCategory: { supplierId, externalCategory: externalCategory.trim() } },
    create: { supplierId, externalCategory: externalCategory.trim(), categoryId }, update: { categoryId },
  });
}

/** Distinct supplier categories that hold products still waiting on a mapping, with counts. */
export async function unmappedCategories(supplierId?: string): Promise<{ supplierId: string; supplier: string; path: string; products: number }[]> {
  const rows = await prisma.supplierProduct.groupBy({
    by: ["supplierId", "categoryPath"], _count: { _all: true },
    where: { ...(supplierId ? { supplierId } : {}), productId: null, status: { in: ["DISCOVERED", "NEEDS_REVIEW", "IMPORT_PENDING"] }, categoryPath: { not: null } },
  });
  const names = new Map((await prisma.supplier.findMany({ select: { id: true, name: true } })).map((s) => [s.id, s.name]));
  const out = [];
  for (const r of rows) {
    if (!r.categoryPath || (await resolveCategory(r.supplierId, r.categoryPath))) continue;
    out.push({ supplierId: r.supplierId, supplier: names.get(r.supplierId) ?? "", path: r.categoryPath, products: r._count._all });
  }
  return out.sort((a, b) => b.products - a.products);
}
