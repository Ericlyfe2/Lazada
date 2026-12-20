/**
 * Cost, margin and picture records for products whose cost the shop owner tracks. A competitor's price is only ever
 * a reference: the selling price comes from the supplier's cost, and only when somebody confirms it.
 */
import type { Prisma, ProductPricing } from "@prisma/client";
import {
  decimalToMinor, productChecks, quotePrice,
  type ProductPricingView, type LandedInputs, type productImageSchema, type productPricingSchema,
} from "@lazaada/shared";
import type { z } from "zod";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { AppError } from "../../lib/errors.js";
import { getFx } from "../sourcing/fx.js";
import { dec } from "./products.js";

const MAX_FX_AGE_MS = 48 * 3_600_000;
const CREDIT = "Photo credit";
const money = (v: bigint | null) => (v === null ? null : dec(v));
const minor = (v: string | null) => (v === null ? null : decimalToMinor(v, "USD")); // every currency here has 2 places
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const specsOf = (v: Prisma.JsonValue): Record<string, string> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {});

const inputsOf = (p: ProductPricing): LandedInputs => ({
  supplierCostMinor: p.supplierCostMinor, supplierFxScaled: p.supplierFxScaled,
  shippingMinor: p.shippingMinor, dutiesMinor: p.dutiesMinor, taxesMinor: p.taxesMinor, localDeliveryMinor: p.localDeliveryMinor, otherMinor: p.otherMinor,
});

async function load(productId: string) {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    include: { pricing: true, images: { orderBy: { sort: "asc" } }, category: { select: { name: true } }, seller: { select: { name: true } } },
  });
  if (!product) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found");
  return product;
}

const pricingFields = (p: ProductPricing): NonNullable<ProductPricingView["pricing"]> => ({
  competitorPrice: money(p.competitorPriceMinor), competitorName: p.competitorName, competitorUrl: p.competitorUrl,
  competitorPageDate: day(p.competitorPageDate), competitorCheckedAt: day(p.competitorCheckedAt),
  supplierName: p.supplierName, supplierUrl: p.supplierUrl, supplierCurrency: p.supplierCurrency, supplierCost: money(p.supplierCostMinor),
  shipping: dec(p.shippingMinor), duties: dec(p.dutiesMinor), taxes: dec(p.taxesMinor), localDelivery: dec(p.localDeliveryMinor), other: dec(p.otherMinor),
  method: p.method, value: money(p.methodValue), costVerifiedAt: p.costVerifiedAt?.toISOString() ?? null,
  imageStatus: p.imageStatus, imageSource: p.imageSource, reviewNote: p.reviewNote,
  supplierRate: p.supplierFxScaled === null ? null : (Number(p.supplierFxScaled) / 1e8).toString(),
});

export async function pricingView(productId: string): Promise<ProductPricingView> {
  const p = await load(productId);
  const row = p.pricing;
  const quote = row ? quotePrice(inputsOf(row), row.method, row.methodValue) : null;
  // the landed cost can be known before a margin has been chosen
  const landed = row ? quotePrice(inputsOf(row), "PROFIT", 0n)?.landedMinor ?? null : null;
  const profitNow = landed === null ? null : p.priceMinor - landed;
  return {
    product: {
      id: p.id, title: p.title, slug: p.slug, brand: p.brand, model: p.model, category: p.category.name, seller: p.seller.name,
      status: p.status, price: dec(p.priceMinor), images: p.images.map((i) => i.url), attribution: specsOf(p.specs)[CREDIT] ?? "",
    },
    pricing: row ? pricingFields(row) : null,
    quote: quote && {
      supplierCostUsd: dec(quote.supplierCostUsdMinor), landed: dec(quote.landedMinor), selling: dec(quote.sellingMinor),
      profit: dec(quote.profitMinor), marginBps: quote.marginBps, markupBps: quote.markupBps,
    },
    atCurrentPrice: profitNow === null || p.priceMinor <= 0n ? null : { profit: dec(profitNow), marginBps: Number((profitNow * 10_000n) / p.priceMinor) },
    checks: productChecks({ costVerified: Boolean(row?.costVerifiedAt), imageExact: row?.imageStatus === "EXACT", reviewNote: row?.reviewNote ?? "" }),
  };
}

/** Saves what is known. Changing anything the price depends on withdraws the confirmation until it is given again. */
export async function savePricing(productId: string, input: z.infer<typeof productPricingSchema>): Promise<ProductPricingView> {
  const product = await load(productId);
  const old = product.pricing;
  const supplierCostMinor = minor(input.supplierCost);
  const fx = supplierCostMinor === null ? null : await getFx(input.supplierCurrency);
  const cost = {
    supplierName: input.supplierName, supplierUrl: input.supplierUrl, supplierCurrency: input.supplierCurrency, supplierCostMinor,
    shippingMinor: minor(input.shipping)!, dutiesMinor: minor(input.duties)!, taxesMinor: minor(input.taxes)!,
    localDeliveryMinor: minor(input.localDelivery)!, otherMinor: minor(input.other)!,
    method: input.method, methodValue: minor(input.value),
  };
  const changed = !old || (Object.keys(cost) as (keyof typeof cost)[]).some((k) => old[k] !== cost[k]);
  const data = {
    ...cost,
    supplierFxScaled: fx?.scaled ?? null, supplierFxAt: fx?.at ?? null,
    competitorPriceMinor: minor(input.competitorPrice), competitorName: input.competitorName, competitorUrl: input.competitorUrl,
    competitorPageDate: input.competitorPageDate ? new Date(input.competitorPageDate) : null,
    competitorCheckedAt: input.competitorCheckedAt ? new Date(input.competitorCheckedAt) : null,
    reviewNote: input.reviewNote,
    ...(changed ? { costVerifiedAt: null, costVerifiedBy: null } : {}),
  };
  // a confirmed quote keeps the exchange rate it was confirmed at
  if (!changed) { data.supplierFxScaled = old.supplierFxScaled; data.supplierFxAt = old.supplierFxAt; }
  await prisma.productPricing.upsert({ where: { productId }, create: { productId, ...data }, update: data });
  return pricingView(productId);
}

/** The staff member states the cost is real; the calculated price becomes what shoppers pay. */
export async function verifyPricing(productId: string, actorId: string): Promise<ProductPricingView> {
  const product = await load(productId);
  const row = product.pricing;
  const missing = [
    !row?.supplierName && "the supplier's name",
    row?.supplierCostMinor == null && "the supplier cost",
    !row?.method && "the pricing method",
    row?.methodValue == null && "the margin, markup or profit",
  ].filter(Boolean);
  if (missing.length > 0) throw new AppError(409, "PRICING_INCOMPLETE", `Add ${missing.join(", ")} and save first.`);
  if (row!.reviewNote.trim()) throw new AppError(409, "NEEDS_REVIEW", "Resolve the review note and clear it first.");
  const fx = await getFx(row!.supplierCurrency);
  if (!fx) throw new AppError(409, "NO_FX", `There is no exchange rate for ${row!.supplierCurrency}. Add one under Sourcing > Pricing and rates.`);
  if (row!.supplierCurrency !== "USD" && Date.now() - fx.at.getTime() > MAX_FX_AGE_MS) throw new AppError(409, "STALE_FX", `The ${row!.supplierCurrency} exchange rate is more than two days old. Update it first.`);
  const quote = quotePrice({ ...inputsOf(row!), supplierFxScaled: fx.scaled }, row!.method, row!.methodValue);
  if (!quote) throw new AppError(409, "PRICING_INCOMPLETE", "These figures do not give a price. Check the margin is below 100%.");
  await prisma.$transaction([
    prisma.productPricing.update({ where: { productId }, data: { costVerifiedAt: new Date(), costVerifiedBy: actorId, supplierFxScaled: fx.scaled, supplierFxAt: fx.at } }),
    prisma.product.update({
      where: { id: productId },
      data: { priceMinor: quote.sellingMinor, ...(product.compareAtMinor !== null && product.compareAtMinor <= quote.sellingMinor ? { compareAtMinor: null } : {}) },
    }),
  ]);
  await bumpFeedVersion();
  return pricingView(productId);
}

/**
 * Puts a picture on a product with its source. A new address replaces the product's pictures (the files themselves stay
 * in storage, and the old addresses go to the activity log). The photo credit stays unless the picture changes.
 */
export async function setProductImage(productId: string, input: z.infer<typeof productImageSchema>): Promise<ProductPricingView> {
  const product = await load(productId);
  const replaced = !product.images.some((i) => i.url === input.url);
  const specs = { ...specsOf(product.specs) };
  if (input.attribution) specs[CREDIT] = input.attribution;
  else if (replaced) delete specs[CREDIT];
  const picture = { imageStatus: input.status, imageSource: input.source };
  await prisma.$transaction([
    ...(replaced ? [prisma.productImage.deleteMany({ where: { productId } }), prisma.productImage.create({ data: { productId, url: input.url, sort: 0 } })] : []),
    prisma.product.update({ where: { id: productId }, data: { specs } }),
    prisma.productPricing.upsert({ where: { productId }, create: { productId, ...picture }, update: picture }),
  ]);
  await bumpFeedVersion();
  return pricingView(productId);
}

// What the activity log shows as the values before a change (no bigints: they cannot be stored as JSON).
export async function pricingSnapshot(productId: string): Promise<Record<string, unknown> | null> {
  const row = await prisma.productPricing.findUnique({ where: { productId } });
  return row ? pricingFields(row) : null;
}
export async function imageSnapshot(productId: string): Promise<Record<string, unknown> | null> {
  const p = await prisma.product.findUnique({ where: { id: productId }, include: { images: { orderBy: { sort: "asc" } }, pricing: true } });
  return p ? { url: p.images.map((i) => i.url).join(" "), source: p.pricing?.imageSource ?? "", attribution: specsOf(p.specs)[CREDIT] ?? "", status: p.pricing?.imageStatus ?? "PENDING" } : null;
}
