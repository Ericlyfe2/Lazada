import type { PrismaClient } from "@prisma/client";
import { NO_PHOTO_URL, demoPhotoUrls } from "./demoPhotos.js";

export interface DraftItem {
  sku: string;
  slug: string;
  title: string;
  description: string;
  categorySlug: string;
  priceMinor: bigint;
  /** Key in DEMO_PHOTOS. Null when there is no picture at all: "No photo yet" is shown instead. */
  photo: string | null;
  brand?: string;
  model?: string;
  specs?: Readonly<Record<string, string>>;
}

/** The "Photo credit" spec for a Wikimedia Commons picture whose licence asks for one (CC BY, CC BY-SA). */
export const commonsCredit = (who: string, licence: string, changes = "placed on a blurred copy of itself") =>
  ({ "Photo credit": `${who}, ${licence}, via Wikimedia Commons (${changes})` });

/**
 * Adds items to one shop as drafts with no stock: shoppers cannot see or buy them until somebody checks the price, sets
 * the stock and makes them active. Items already there (by SKU) keep their price, stock, status and text, so it is safe
 * to repeat. The one change made to them: one still showing "No photo yet" gets its picture once the list has one.
 */
export async function addDrafts(prisma: PrismaClient, sellerSlug: string, items: readonly DraftItem[]): Promise<{ added: string[]; skipped: string[]; photoed: string[] }> {
  const seller = await prisma.seller.findUnique({ where: { slug: sellerSlug } });
  if (!seller) throw new Error(`No shop called "${sellerSlug}"`);
  const categories = new Map((await prisma.category.findMany({ where: { slug: { in: items.map((i) => i.categorySlug) } } })).map((c) => [c.slug, c.id]));
  for (const i of items) if (!categories.has(i.categorySlug)) throw new Error(`The ${i.categorySlug} category does not exist`);
  return prisma.$transaction(async (tx) => {
    const have = new Map((await tx.productVariant.findMany({
      where: { sku: { in: items.map((i) => i.sku) } },
      select: { sku: true, product: { select: { id: true, specs: true, images: { select: { url: true } } } } },
    })).map((v) => [v.sku, v.product]));
    const added: string[] = [], skipped: string[] = [], photoed: string[] = [];
    for (const i of items) {
      const product = have.get(i.sku);
      if (product) {
        skipped.push(i.title);
        // Only the placeholder is replaced: a picture somebody uploaded, or any second picture, is never touched.
        if (i.photo !== null && product.images.length === 1 && product.images[0]!.url === NO_PHOTO_URL) {
          const credit = i.specs?.["Photo credit"];
          const specs = product.specs !== null && typeof product.specs === "object" && !Array.isArray(product.specs) ? product.specs : {};
          await tx.productImage.deleteMany({ where: { productId: product.id } });
          await tx.product.update({
            where: { id: product.id },
            data: {
              images: { create: demoPhotoUrls(i.photo, 0).map((url, sort) => ({ url, sort })) },
              ...(credit === undefined ? {} : { specs: { ...specs, "Photo credit": credit } }),
            },
          });
          photoed.push(i.title);
        }
        continue;
      }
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
    return { added, skipped, photoed };
  }, { timeout: 60_000 });
}
