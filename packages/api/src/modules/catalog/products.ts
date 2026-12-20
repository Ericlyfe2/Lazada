import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { EXPONENT, decimalToMinor, minorToDecimalString, productChecks, type AdminProduct } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { NO_PHOTO_URL } from "../../db/demoPhotos.js";
import { AppError } from "../../lib/errors.js";

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "item";
export const suffix = () => randomBytes(2).toString("hex");
export const dec = (minor: bigint) => minorToDecimalString(minor, EXPONENT.USD);
const toMinor = (s: string) => decimalToMinor(s, "USD");

const withStock = {
  variants: { select: { id: true, stock: true } },
  pricing: { select: { costVerifiedAt: true, imageStatus: true, reviewNote: true } },
} as const;

export async function findAdminProduct(id: string): Promise<AdminProduct | null> {
  const p = await prisma.product.findUnique({ where: { id }, include: withStock });
  return p ? toAdminProduct(p) : null;
}

function toAdminProduct(p: Prisma.ProductGetPayload<{ include: typeof withStock }>): AdminProduct {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    price: dec(p.priceMinor),
    compareAt: p.compareAtMinor === null ? null : dec(p.compareAtMinor),
    status: p.status,
    freeShipping: p.freeShipping,
    coinEligible: p.coinEligible,
    soldCount: p.soldCount,
    categoryId: p.categoryId,
    sellerId: p.sellerId,
    stock: p.variants.reduce((n, v) => n + v.stock, 0),
    checks: p.pricing ? productChecks({ costVerified: Boolean(p.pricing.costVerifiedAt), imageExact: p.pricing.imageStatus === "EXACT", reviewNote: p.pricing.reviewNote }) : null,
  };
}

const productWhere = (q: string, sellerId?: string) => ({
  ...(q ? { title: { contains: q, mode: "insensitive" as const } } : {}),
  ...(sellerId ? { sellerId } : {}),
});

export async function listAdminProducts(q: string, sellerId?: string, page = 1, take = 200): Promise<AdminProduct[]> {
  const rows = await prisma.product.findMany({
    where: productWhere(q, sellerId),
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * take,
    take,
    include: withStock,
  });
  return rows.map(toAdminProduct);
}

export const countAdminProducts = (q: string) => prisma.product.count({ where: productWhere(q) });

interface NewProduct {
  title: string;
  categoryId: string;
  sellerId: string;
  price: string;
  compareAt?: string | null | undefined;
  freeShipping: boolean;
  coinEligible?: boolean | undefined;
  imageUrl?: string | undefined;
  stock: number;
}

export async function createProduct(b: NewProduct): Promise<AdminProduct> {
  const slug = `${slugify(b.title)}-${suffix()}`;
  const [category, seller] = await Promise.all([
    prisma.category.findUnique({ where: { id: b.categoryId }, select: { id: true } }),
    prisma.seller.findUnique({ where: { id: b.sellerId }, select: { id: true } }),
  ]);
  if (!category || !seller) throw new AppError(404, "REFERENCE_NOT_FOUND", "Category or seller not found");
  const p = await prisma.product.create({
    data: {
      title: b.title,
      slug,
      categoryId: b.categoryId,
      sellerId: b.sellerId,
      priceMinor: toMinor(b.price),
      compareAtMinor: b.compareAt ? toMinor(b.compareAt) : null,
      freeShipping: b.freeShipping,
      coinEligible: b.coinEligible ?? false,
      images: { create: [{ url: b.imageUrl ?? NO_PHOTO_URL, sort: 0 }] },
      variants: { create: [{ name: "Default", sku: `SKU-${slug}`, stock: b.stock }] },
    },
    include: withStock,
  });
  await bumpFeedVersion();
  return toAdminProduct(p);
}

type ProductPatch = Partial<Omit<NewProduct, "imageUrl">> & { status?: "DRAFT" | "ACTIVE" | "ARCHIVED" | undefined };

/** `ownerSellerId` restricts the change to that seller's products. */
export async function updateProduct(id: string, b: { [K in keyof ProductPatch]: ProductPatch[K] | undefined }, ownerSellerId?: string): Promise<AdminProduct> {
  const current = await prisma.product.findFirst({ where: { id, ...(ownerSellerId ? { sellerId: ownerSellerId } : {}) }, include: withStock });
  if (!current) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  // A product whose cost is tracked goes on sale only once that cost has been confirmed.
  if (b.status === "ACTIVE" && current.status !== "ACTIVE" && current.pricing && !current.pricing.costVerifiedAt) {
    throw new AppError(409, "PRICE_NOT_VERIFIED", "Confirm the supplier cost and price before putting this product on sale.");
  }
  const data: Prisma.ProductUncheckedUpdateInput = {};
  if (b.title !== undefined) data.title = b.title;
  if (b.price !== undefined) data.priceMinor = toMinor(b.price);
  if (b.compareAt !== undefined) data.compareAtMinor = b.compareAt === null ? null : toMinor(b.compareAt);
  if (b.status !== undefined) data.status = b.status;
  if (b.freeShipping !== undefined) data.freeShipping = b.freeShipping;
  if (b.coinEligible !== undefined) data.coinEligible = b.coinEligible;
  if (b.categoryId !== undefined) data.categoryId = b.categoryId;
  if (b.sellerId !== undefined) data.sellerId = b.sellerId;
  const [only, ...more] = current.variants;
  if (b.stock !== undefined && (!only || more.length > 0)) {
    throw new AppError(409, "HAS_VARIANTS", "This product has several variants; set their stock one by one");
  }
  try {
    // one transaction: a rejected edit must not leave the new stock behind
    const updated = await prisma.$transaction(async (tx) => {
      if (b.stock !== undefined) await tx.productVariant.update({ where: { id: only!.id }, data: { stock: b.stock } });
      return tx.product.update({ where: { id }, data, include: withStock });
    });
    await bumpFeedVersion();
    return toAdminProduct(updated);
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2003") {
      throw new AppError(404, "REFERENCE_NOT_FOUND", "Category or seller not found");
    }
    throw e;
  }
}
