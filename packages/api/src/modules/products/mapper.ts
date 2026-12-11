import type { Prisma } from "@prisma/client";
import { toMoney, type ProductCard, type RateContext, type SellerMini } from "@lazaada/shared";
import { demoCardUrl } from "../../db/demoPhotos.js";

export const cardInclude = {
  seller: true,
  images: { orderBy: { sort: "asc" }, take: 1 },
} satisfies Prisma.ProductInclude;

export type CardRow = Prisma.ProductGetPayload<{ include: typeof cardInclude }>;

const COIN_BPS = 200n; // 2% of price returned as coins on eligible items
const CARD_IMAGE_PX = 360; // card slots are ~195 CSS px; 360 covers 2x screens without shipping the 600px original

/** Serve cards a right-sized copy: our demo photos have one stored, placeholder hosts take the size from the URL. */
export function thumb(url: string, px: number = CARD_IMAGE_PX): string {
  return demoCardUrl(url) ?? url.replace(/^(https:\/\/picsum\.photos\/seed\/[^/]+)\/\d+\/\d+$/, `$1/${px}/${px}`);
}

export function toSeller(s: CardRow["seller"]): SellerMini {
  return { id: s.id, name: s.name, slug: s.slug, city: s.city, isMall: s.isMall };
}

/**
 * Currency-independent card data: this is what gets cached in Redis. Money stays
 * in base minor units (as strings, since JSON has no bigint) and is converted per request.
 */
export interface RawCard {
  id: string;
  slug: string;
  title: string;
  imageUrl: string | null;
  priceMinor: string;
  compareAtMinor: string | null;
  freeShipping: boolean;
  coinEligible: boolean;
  seller: SellerMini;
  rating: number;
  soldCount: number;
}

export function toRaw(row: CardRow): RawCard {
  const first = row.images[0]?.url;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    imageUrl: first ? (row.images[0]?.thumbUrl ?? thumb(first)) : null,
    priceMinor: row.priceMinor.toString(),
    compareAtMinor: row.compareAtMinor === null ? null : row.compareAtMinor.toString(),
    freeShipping: row.freeShipping,
    coinEligible: row.coinEligible,
    seller: toSeller(row.seller),
    rating: Number(row.rating.toString()),
    soldCount: row.soldCount,
  };
}

export function cardFromRaw(raw: RawCard, ctx: RateContext): ProductCard {
  const price = BigInt(raw.priceMinor);
  const compare = raw.compareAtMinor === null ? null : BigInt(raw.compareAtMinor);
  const hasDiscount = compare !== null && compare > price;
  return {
    id: raw.id,
    slug: raw.slug,
    title: raw.title,
    imageUrl: raw.imageUrl,
    price: toMoney(price, ctx),
    compareAt: hasDiscount && compare !== null ? toMoney(compare, ctx) : null,
    discountPct: hasDiscount && compare !== null ? Number(((compare - price) * 100n) / compare) : null,
    freeShipping: raw.freeShipping,
    coinEligible: raw.coinEligible,
    coinSavings: raw.coinEligible ? toMoney((price * COIN_BPS) / 10_000n, ctx) : null,
    seller: raw.seller,
    rating: raw.rating,
    soldCount: raw.soldCount,
  };
}

export function toCard(row: CardRow, ctx: RateContext): ProductCard {
  return cardFromRaw(toRaw(row), ctx);
}
