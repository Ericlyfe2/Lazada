import type { PrismaClient } from "@prisma/client";
import { NO_PHOTO_URL, demoPhotoUrls } from "./demoPhotos.js";

export interface DraftItem {
  sku: string;
  slug: string;
  title: string;
  description: string;
  categorySlug: string;
  priceMinor: bigint;
  /** Key in DEMO_PHOTOS. Null when no free photo of this exact model exists: "No photo yet" is shown instead. */
  photo: string | null;
  brand?: string;
  model?: string;
  specs?: Readonly<Record<string, string>>;
}

/**
 * Adds items to one shop as drafts with no stock: shoppers cannot see or buy them until somebody checks the price, sets
 * the stock and makes them active. Items already there (by SKU) are left exactly as they are, so it is safe to repeat.
 */
export async function addDrafts(prisma: PrismaClient, sellerSlug: string, items: readonly DraftItem[]): Promise<{ added: string[]; skipped: string[] }> {
  const seller = await prisma.seller.findUnique({ where: { slug: sellerSlug } });
  if (!seller) throw new Error(`No shop called "${sellerSlug}"`);
  const categories = new Map((await prisma.category.findMany({ where: { slug: { in: items.map((i) => i.categorySlug) } } })).map((c) => [c.slug, c.id]));
  for (const i of items) if (!categories.has(i.categorySlug)) throw new Error(`The ${i.categorySlug} category does not exist`);
  return prisma.$transaction(async (tx) => {
    const have = new Set((await tx.productVariant.findMany({ where: { sku: { in: items.map((i) => i.sku) } }, select: { sku: true } })).map((v) => v.sku));
    const added: string[] = [], skipped: string[] = [];
    for (const i of items) {
      if (have.has(i.sku)) { skipped.push(i.title); continue; }
      const photos = i.photo === null ? [NO_PHOTO_URL] : demoPhotoUrls(i.photo, 0);
      await tx.product.create({
        data: {
          sellerId: seller.id, categoryId: categories.get(i.categorySlug)!, title: i.title, slug: i.slug, description: i.description,
          priceMinor: i.priceMinor, status: "DRAFT", brand: i.brand ?? null, model: i.model ?? null, specs: { ...i.specs },
          images: { create: photos.map((url, sort) => ({ url, sort })) },
          variants: { create: [{ name: "Default", sku: i.sku, stock: 0 }] },
        },
      });
      added.push(i.title);
    }
    return { added, skipped };
  }, { timeout: 60_000 });
}
