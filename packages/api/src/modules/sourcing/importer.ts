import { BASE_CURRENCY } from "@lazaada/shared";
import { randomBytes } from "node:crypto";
import type { Prisma, Supplier, SupplierProductStatus } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { resolveCategory } from "./categories.js";
import { buildContext } from "./context.js";
import { getAdapter } from "./registry.js";
import { compare } from "./dedupe.js";
import { logEvent } from "./events.js";
import { getFx } from "./fx.js";
import { sellableStock } from "./inventory.js";
import { requestImageMirror } from "./mirror.js";
import { normaliseProduct } from "./normalise.js";
import { ensurePlatformSeller } from "./platform.js";
import { priceMovedBps, priceOffer } from "./pricing.js";
import { getSettings, ruleFor, type SourcingSettings } from "./settings.js";
import type { SourceProduct } from "./types.js";

const slugify = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60) || "item";
const short = (): string => randomBytes(4).toString("hex");

/** The supplier's stated attributes become the product's specifications; "model" also gets its own column. */
function productFacts(attributes: unknown): { model: string | null; specs: Prisma.InputJsonValue } {
  const entries = Object.entries((attributes ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== "");
  const model = entries.find(([k]) => /^model( (number|no\.?))?$/i.test(k))?.[1] ?? null;
  return { model, specs: Object.fromEntries(entries.filter(([, v]) => v !== model)) };
}

export type IngestOutcome = "CREATED" | "UPDATED" | "UNCHANGED" | "FAILED";

/**
 * Step 1: bring one supplier listing into the staging tables. Nothing here touches the storefront. Bad listings are
 * kept (as IMPORT_FAILED, with the reasons) so an admin can see what the supplier sent instead of it silently vanishing.
 */
export async function ingestProduct(supplier: Pick<Supplier, "id" | "kind">, raw: SourceProduct, now: Date, jobId: string | null): Promise<{ outcome: IngestOutcome; supplierProductId: string | null }> {
  const norm = normaliseProduct(raw);
  const externalId = String(raw.externalId ?? "").slice(0, 200);
  if (!externalId) return { outcome: "FAILED", supplierProductId: null };

  if (!norm.ok) {
    const reason = norm.reasons.join("; ").slice(0, 400);
    const sp = await prisma.supplierProduct.upsert({
      where: { supplierId_externalId: { supplierId: supplier.id, externalId } },
      create: { supplierId: supplier.id, externalId, title: String(raw.title ?? "").slice(0, 200) || "(untitled)", currency: String(raw.currency ?? "").slice(0, 8), contentHash: "", status: "IMPORT_FAILED", statusReason: reason, lastSyncedAt: now },
      update: { lastSyncedAt: now },
    });
    // an admin's rejection stands, whatever the supplier sends next
    if (sp.status !== "REJECTED" && sp.status !== "IMPORT_FAILED") await prisma.supplierProduct.update({ where: { id: sp.id }, data: { status: "IMPORT_FAILED", statusReason: reason } });
    else if (sp.status === "IMPORT_FAILED") await prisma.supplierProduct.update({ where: { id: sp.id }, data: { statusReason: reason } });
    await logEvent({ level: "WARN", kind: "IMPORT_REJECTED", message: `Listing ${externalId} rejected: ${reason}`, supplierId: supplier.id, jobId, supplierProductId: sp.id });
    return { outcome: "FAILED", supplierProductId: sp.id };
  }

  const p = norm.product;
  const existing = await prisma.supplierProduct.findUnique({ where: { supplierId_externalId: { supplierId: supplier.id, externalId } }, include: { variants: true } });
  const data = {
    externalSku: p.externalSku ?? null, title: p.title, description: p.description, brand: p.brand ?? null, barcode: p.barcode ?? null, categoryPath: p.categoryPath ?? null,
    sourceUrl: p.sourceUrl ?? null, currency: p.currency, images: p.images as Prisma.InputJsonValue, attributes: p.attributes as Prisma.InputJsonValue,
    originCountry: p.originCountry ?? null, shipDaysMin: p.shipDaysMin ?? null, shipDaysMax: p.shipDaysMax ?? null, contentHash: p.contentHash, lastSyncedAt: now,
  };

  const sp = existing
    ? await prisma.supplierProduct.update({ where: { id: existing.id }, data: { ...data, ...(existing.status === "IMPORT_FAILED" || existing.status === "SUPPLIER_UNAVAILABLE" ? { status: existing.productId ? "IMPORTED" : "DISCOVERED", statusReason: null } : {}) } })
    : await prisma.supplierProduct.create({ data: { supplierId: supplier.id, externalId, ...data, status: "DISCOVERED" } });

  const seen = new Set<string>();
  for (const v of p.variants) {
    seen.add(v.externalId);
    const vData = { sku: v.sku ?? null, barcode: v.barcode ?? null, name: v.name, attributes: v.attributes as Prisma.InputJsonValue, costMinor: v.costMinor, currency: p.currency, stock: v.stock, stockAt: now, weightGrams: v.weightGrams ?? null, imageUrl: v.imageUrl ?? null };
    await prisma.supplierVariant.upsert({
      where: { supplierProductId_externalId: { supplierProductId: sp.id, externalId: v.externalId } },
      create: { supplierProductId: sp.id, externalId: v.externalId, ...vData }, update: vData,
    });
  }
  // A variant the supplier no longer lists is unavailable, not "unknown".
  const gone = (existing?.variants ?? []).filter((v) => !seen.has(v.externalId)).map((v) => v.id);
  if (gone.length) await prisma.supplierVariant.updateMany({ where: { id: { in: gone } }, data: { stock: 0, stockAt: now } });

  if (!existing) return { outcome: "CREATED", supplierProductId: sp.id };
  return { outcome: existing.contentHash === p.contentHash ? "UNCHANGED" : "UPDATED", supplierProductId: sp.id };
}

/** Best-effort shipping quote (US cents) for one supplier variant. Returns null when the adapter cannot or does not quote. */
async function quoteShippingMinor(supplier: Supplier, variantExternalId: string, qty: number, currency: string, now: Date): Promise<bigint | null> {
  let adapter;
  try { adapter = getAdapter(supplier.integration); } catch { return null; }
  if (!adapter?.capabilities?.shippingQuote || !adapter.quoteShipping) return null;
  const ctx = buildContext(supplier, now);
  try {
    const q = await adapter.quoteShipping(ctx, variantExternalId, qty, "US");
    if (!q || q.amount <= 0n) return null;
    if (q.currency === BASE_CURRENCY) return q.amount;
    const ofx = await getFx(q.currency);
    if (!ofx || ofx.scaled <= 0n) return null;
    return (q.amount * ofx.scaled + 50_000_000n) / 100_000_000n;
  } catch {
    return null;
  }
}

export interface ImportResult { supplierProductId: string; status: SupplierProductStatus; productId: string | null; reason?: string }

async function setStatus(id: string, status: SupplierProductStatus, reason: string | null, extra: Prisma.SupplierProductUncheckedUpdateInput = {}): Promise<void> {
  await prisma.supplierProduct.update({ where: { id }, data: { status, statusReason: reason, ...extra } });
}

/**
 * Step 2: turn a staged listing into a storefront product owned by the platform shop. Refuses (with a reason an admin
 * can act on) when the supplier is paused or suspended, the category is unmapped, the price cannot be computed, or the
 * product looks like a duplicate. Unverified suppliers are always imported as drafts, whatever was asked.
 */
export async function importProduct(supplierProductId: string, opts: { publish: boolean; now?: Date; settings?: SourcingSettings }): Promise<ImportResult> {
  const now = opts.now ?? new Date();
  const settings = opts.settings ?? (await getSettings());
  const sp = await prisma.supplierProduct.findUnique({ where: { id: supplierProductId }, include: { supplier: true, variants: true } });
  if (!sp) throw new AppError(404, "NOT_FOUND", "Supplier product not found");
  const fail = async (status: SupplierProductStatus, reason: string): Promise<ImportResult> => {
    await setStatus(sp.id, status, reason);
    await logEvent({ level: "WARN", kind: "IMPORT_HELD", message: `${sp.title}: ${reason}`, supplierId: sp.supplierId, supplierProductId: sp.id });
    return { supplierProductId: sp.id, status, productId: sp.productId, reason };
  };
  if (sp.productId) return { supplierProductId: sp.id, status: sp.status, productId: sp.productId, reason: "Already imported" };
  if (settings.importsPaused) throw new AppError(409, "IMPORTS_PAUSED", "Importing is paused in Sourcing Settings");
  if (sp.supplier.paused) throw new AppError(409, "SUPPLIER_PAUSED", "This supplier is paused");
  if (sp.supplier.verification === "SUSPENDED") throw new AppError(409, "SUPPLIER_SUSPENDED", "This supplier is suspended");
  if (sp.status === "REJECTED") throw new AppError(409, "LISTING_REJECTED", "An admin rejected this listing. Restore it first.");
  if (sp.status === "IMPORT_FAILED") throw new AppError(409, "LISTING_INVALID", sp.statusReason ?? "This listing failed validation");

  await setStatus(sp.id, "IMPORTING", null);
  const cat = await resolveCategory(sp.supplierId, sp.categoryPath);
  if (!cat) return fail("NEEDS_REVIEW", `Category "${sp.categoryPath ?? "(none)"}" is not mapped to a Lazaada category`);

  // Duplicate check against products Lazaada already sells from suppliers.
  const candidates = await prisma.product.findMany({ where: { source: "SOURCED", categoryId: cat.categoryId }, select: { id: true, title: true, brand: true }, take: 500 });
  const barcodes = sp.variants.map((v) => v.barcode).filter((b): b is string => !!b).concat(sp.barcode ? [sp.barcode] : []);
  const barcodeOwners = barcodes.length ? await prisma.supplierProduct.findMany({ where: { productId: { not: null }, id: { not: sp.id }, OR: [{ barcode: { in: barcodes } }, { variants: { some: { barcode: { in: barcodes } } } }] }, select: { productId: true } }) : [];
  const dupes: { productId: string; confidence: "EXACT" | "LIKELY" | "POSSIBLE"; score: number; reason: string }[] = [];
  for (const o of barcodeOwners) if (o.productId) dupes.push({ productId: o.productId, confidence: "EXACT", score: 100, reason: "same barcode" });
  const mine = { title: sp.title, brand: sp.brand, barcode: sp.barcode, options: sp.variants.map((v) => v.name) };
  for (const c of candidates) {
    if (dupes.some((d) => d.productId === c.id)) continue;
    const m = compare(mine, { title: c.title, brand: c.brand });
    if (m.confidence !== "DISTINCT") dupes.push({ productId: c.id, confidence: m.confidence, score: m.score, reason: m.reason });
  }
  for (const d of dupes) {
    await prisma.supplierDuplicate.upsert({
      where: { supplierProductId_candidateProductId: { supplierProductId: sp.id, candidateProductId: d.productId } },
      create: { supplierProductId: sp.id, candidateProductId: d.productId, confidence: d.confidence, score: d.score, reason: d.reason }, update: {},
    });
  }
  if (dupes.some((d) => d.confidence === "EXACT" || d.confidence === "LIKELY")) return fail("NEEDS_REVIEW", "Looks like a product Lazaada already sells. Review it in Duplicate Review (merge it as another supplier offer, or keep it separate).");

  // Price every variant before anything is created.
  const fx = await getFx(sp.currency);
  const { slug: categorySlug } = await prisma.category.findUniqueOrThrow({ where: { id: cat.categoryId }, select: { slug: true } });
  const rule = ruleFor(settings, sp.supplier.settings, { category: categorySlug, brand: sp.brand });
  // Real shipping quotes from the supplier (best-effort; null means "use the estimate").
  const quotes = new Map<string, bigint | null>();
  await Promise.all(sp.variants.map(async (v) => { quotes.set(v.externalId, await quoteShippingMinor(sp.supplier, v.externalId, 1, sp.currency, now)); }));
  const priced = sp.variants.map((v) => ({ v, r: priceOffer({ costMinor: v.costMinor, currency: sp.currency, fxScaled: fx?.scaled ?? null, fxAt: fx?.at ?? null, shippingMinor: quotes.get(v.externalId) ?? null, now }, rule) }));
  const good = priced.filter((x) => x.r.outcome === "OK");
  if (good.length === 0) {
    const why = priced[0]?.r.outcome ?? "INVALID";
    const msg = why === "NO_FX" ? `No exchange rate for ${sp.currency}. Add one in Pricing Rules.` : why === "STALE_FX" ? `The ${sp.currency} exchange rate is older than ${rule.maxFxAgeHours} hours. Refresh it in Pricing Rules.` : why === "BELOW_MARGIN" ? "The price rule cannot reach the minimum margin for this product" : "No variant has a usable price";
    return fail("PRICE_REVIEW", msg);
  }

  const shop = await ensurePlatformSeller();
  const wantLive = opts.publish && sp.supplier.verification === "VERIFIED" && sp.status !== "NEEDS_REVIEW" && !dupes.some((d) => d.confidence === "POSSIBLE");
  const base = good.reduce((m, x) => (x.r.retailMinor! < m ? x.r.retailMinor! : m), good[0]!.r.retailMinor!);
  const images = (Array.isArray(sp.images) ? sp.images : []).filter((x): x is string => typeof x === "string");

  const product = await prisma.$transaction(async (tx) => {
    const created = await tx.product.create({
      data: {
        sellerId: shop.id, categoryId: cat.categoryId, title: sp.title, slug: `${slugify(sp.title)}-${short()}`, description: sp.description, priceMinor: base, baseCurrency: BASE_CURRENCY,
        status: wantLive ? "ACTIVE" : "DRAFT", source: "SOURCED", brand: sp.brand, ...productFacts(sp.attributes), freeShipping: false, coinEligible: false,
        images: { create: images.map((url, i) => ({ url, sort: i })) },
      },
    });
    for (const x of good) {
      const pv = await tx.productVariant.create({
        data: { productId: created.id, name: x.v.name, sku: `SRC-${short()}-${short()}`.toUpperCase(), priceDeltaMinor: x.r.retailMinor! - base, stock: sellableStock(x.v.stock, x.v.stockAt, now, settings) },
      });
      const offer = await tx.supplierOffer.create({
        data: { supplierVariantId: x.v.id, productVariantId: pv.id, priority: 0, active: true, shipDaysMin: sp.shipDaysMin, shipDaysMax: sp.shipDaysMax, shippingMinor: x.r.shippingMinor, landedMinor: x.r.landedMinor, retailMinor: x.r.retailMinor, marginBps: x.r.marginBps, verifiedAt: now },
      });
      await tx.supplierPriceCalc.create({
        data: { offerId: offer.id, costMinor: x.v.costMinor, currency: sp.currency, fxScaled: x.r.fxScaled ?? 0n, fxSource: fx?.source ?? "none", fxAt: x.r.fxAt ?? now, landedMinor: x.r.landedMinor, retailMinor: x.r.retailMinor!, profitMinor: x.r.profitMinor ?? 0n, marginBps: x.r.marginBps ?? 0, rule: rule as unknown as Prisma.InputJsonValue, outcome: x.r.outcome },
      });
    }
    await tx.supplierProduct.update({ where: { id: sp.id }, data: { productId: created.id, status: wantLive ? "PUBLISHED" : "IMPORTED", statusReason: wantLive ? null : opts.publish ? "Held as a draft: supplier is not verified, or the product needs a review" : null } });
    return created;
  });
  await bumpFeedVersion();
  if (settings.mirrorImages) await requestImageMirror(sp.supplierId); // pictures are copied to our own storage in the background
  await logEvent({ level: "INFO", kind: wantLive ? "PUBLISHED" : "IMPORTED", message: `${sp.title} ${wantLive ? "published" : "imported as a draft"} (${good.length} of ${priced.length} variants priced)`, supplierId: sp.supplierId, supplierProductId: sp.id });
  return { supplierProductId: sp.id, status: wantLive ? "PUBLISHED" : "IMPORTED", productId: product.id };
}

/**
 * Re-prices and re-stocks an imported product from its latest supplier data. A large supplier price move is NOT
 * applied automatically: the product goes to PRICE_REVIEW and keeps its current price until an admin approves it.
 * The storefront price is the highest retail among the variant's active offers, so whichever supplier ships it the
 * margin holds. Existing order prices are never touched (orders keep their own snapshot).
 */
export async function applyPricingAndStock(supplierProductId: string, opts: { now?: Date; settings?: SourcingSettings; approvePriceMove?: boolean } = {}): Promise<{ held: boolean; reason?: string }> {
  const now = opts.now ?? new Date();
  const settings = opts.settings ?? (await getSettings());
  const sp = await prisma.supplierProduct.findUnique({ where: { id: supplierProductId }, include: { supplier: true } });
  if (!sp?.productId) return { held: false };
  const productId = sp.productId;
  const fx = await getFx(sp.currency);
  const target = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { slug: true, brand: true, category: { select: { slug: true } } } });
  const rule = ruleFor(settings, sp.supplier.settings, { category: target.category.slug, brand: target.brand, slug: target.slug });
  const pvs = await prisma.productVariant.findMany({ where: { productId }, select: { id: true } });
  const offers = await prisma.supplierOffer.findMany({ where: { productVariantId: { in: pvs.map((p) => p.id) } }, include: { supplierVariant: { include: { supplierProduct: { include: { supplier: true } } } } } });

  const retailByPv = new Map<string, bigint>();
  const stockByPv = new Map<string, number>(pvs.map((p) => [p.id, 0]));
  const updates: { offerId: string; res: ReturnType<typeof priceOffer>; cost: bigint; currency: string; fxSource: string; shipInput: bigint | null }[] = [];
  let held: string | null = null;
  let priceTrouble: string | null = null;

  for (const o of offers) {
    const sv = o.supplierVariant;
    const off = !o.active || sv.supplierProduct.supplier.paused || sv.supplierProduct.supplier.verification === "SUSPENDED" || ["SUPPLIER_UNAVAILABLE", "SUSPENDED", "ARCHIVED", "REJECTED"].includes(sv.supplierProduct.status);
    if (!off) stockByPv.set(o.productVariantId, (stockByPv.get(o.productVariantId) ?? 0) + sellableStock(sv.stock, sv.stockAt, now, settings));
    const ofx = sv.supplierProduct.id === sp.id ? fx : await getFx(sv.currency);
    const quotedShip = await quoteShippingMinor(sv.supplierProduct.supplier, sv.externalId, 1, sv.currency, now);
    const shipInput = quotedShip ?? o.shippingMinor;
    const res = priceOffer({ costMinor: sv.costMinor, currency: sv.currency, fxScaled: ofx?.scaled ?? null, fxAt: ofx?.at ?? null, shippingMinor: shipInput, now }, rule);
    if (res.outcome !== "OK" || res.retailMinor === null) {
      priceTrouble = res.outcome === "NO_FX" ? `No exchange rate for ${sv.currency}` : res.outcome === "STALE_FX" ? `The ${sv.currency} exchange rate is stale` : "The price rule cannot reach the minimum margin";
      if (o.retailMinor !== null && !off) retailByPv.set(o.productVariantId, o.retailMinor > (retailByPv.get(o.productVariantId) ?? 0n) ? o.retailMinor : (retailByPv.get(o.productVariantId) ?? 0n));
      continue;
    }
    if (o.retailMinor !== null && !opts.approvePriceMove) {
      const moved = priceMovedBps(o.retailMinor, res.retailMinor);
      if (moved >= settings.priceReviewBps && o.retailMinor !== res.retailMinor) {
        held = `Supplier price moved ${(moved / 100).toFixed(1)}%; the storefront price is unchanged until an admin approves it`;
        if (!off) retailByPv.set(o.productVariantId, o.retailMinor > (retailByPv.get(o.productVariantId) ?? 0n) ? o.retailMinor : (retailByPv.get(o.productVariantId) ?? 0n));
        continue;
      }
    }
    updates.push({ offerId: o.id, res, cost: sv.costMinor, currency: sv.currency, fxSource: ofx?.source ?? "none", shipInput });
    if (!off) retailByPv.set(o.productVariantId, res.retailMinor > (retailByPv.get(o.productVariantId) ?? 0n) ? res.retailMinor : (retailByPv.get(o.productVariantId) ?? 0n));
  }

  await prisma.$transaction(async (tx) => {
    for (const u of updates) {
      const cur = await tx.supplierOffer.findUnique({ where: { id: u.offerId }, select: { retailMinor: true, landedMinor: true } });
      await tx.supplierOffer.update({ where: { id: u.offerId }, data: { shippingMinor: u.shipInput, landedMinor: u.res.landedMinor, retailMinor: u.res.retailMinor, marginBps: u.res.marginBps, verifiedAt: now } });
      if (cur?.retailMinor !== u.res.retailMinor || cur?.landedMinor !== u.res.landedMinor) {
        await tx.supplierPriceCalc.create({ data: { offerId: u.offerId, costMinor: u.cost, currency: u.currency, fxScaled: u.res.fxScaled ?? 0n, fxSource: u.fxSource, fxAt: u.res.fxAt ?? now, landedMinor: u.res.landedMinor, retailMinor: u.res.retailMinor!, profitMinor: u.res.profitMinor ?? 0n, marginBps: u.res.marginBps ?? 0, rule: rule as unknown as Prisma.InputJsonValue, outcome: u.res.outcome } });
      }
    }
    if (retailByPv.size > 0) {
      const base = [...retailByPv.values()].reduce((m, x) => (x < m ? x : m));
      await tx.product.update({ where: { id: productId }, data: { priceMinor: base } });
      for (const pv of pvs) {
        const r = retailByPv.get(pv.id);
        await tx.productVariant.update({ where: { id: pv.id }, data: { stock: stockByPv.get(pv.id) ?? 0, ...(r !== undefined ? { priceDeltaMinor: r - base } : {}) } });
      }
    } else {
      for (const pv of pvs) await tx.productVariant.update({ where: { id: pv.id }, data: { stock: stockByPv.get(pv.id) ?? 0 } });
    }
  });

  const anyStock = [...stockByPv.values()].some((n) => n > 0);
  const prod = await prisma.product.findUnique({ where: { id: productId }, select: { status: true } });
  const live = prod?.status === "ACTIVE";
  let status: SupplierProductStatus = sp.status;
  let reason: string | null = null;
  if (held) { status = "PRICE_REVIEW"; reason = held; }
  else if (priceTrouble && live) { status = "PRICE_REVIEW"; reason = priceTrouble; }
  else if (live && !anyStock) status = "OUT_OF_STOCK";
  else if (["OUT_OF_STOCK", "PRICE_REVIEW"].includes(sp.status)) status = live ? "PUBLISHED" : "IMPORTED";
  if (status !== sp.status || reason !== sp.statusReason) await setStatus(sp.id, status, reason);
  if (held) await logEvent({ level: "WARN", kind: "PRICE_HELD", message: `${sp.title}: ${held}`, supplierId: sp.supplierId, supplierProductId: sp.id });
  await bumpFeedVersion();
  return held ? { held: true, reason: held } : { held: false };
}

/** Admin merges a duplicate: the new supplier listing becomes another offer on an existing product. */
export async function mergeIntoProduct(supplierProductId: string, candidateProductId: string, mapping: Record<string, string> | undefined, settings?: SourcingSettings): Promise<void> {
  const sp = await prisma.supplierProduct.findUnique({ where: { id: supplierProductId }, include: { variants: true } });
  if (!sp) throw new AppError(404, "NOT_FOUND", "Supplier product not found");
  if (sp.productId) throw new AppError(409, "ALREADY_IMPORTED", "This listing is already attached to a product");
  const target = await prisma.product.findUnique({ where: { id: candidateProductId }, include: { variants: true } });
  if (!target || target.source !== "SOURCED") throw new AppError(404, "TARGET_NOT_FOUND", "Pick a sourced product to merge into");
  const targetOffers = await prisma.supplierOffer.findMany({ where: { productVariantId: { in: target.variants.map((v) => v.id) } }, include: { supplierVariant: true } });
  const pairs: { svId: string; pvId: string }[] = [];
  const unmatched: string[] = [];
  for (const v of sp.variants) {
    let pvId = mapping?.[v.id];
    if (!pvId) {
      const byBarcode = v.barcode ? targetOffers.find((o) => o.supplierVariant.barcode === v.barcode) : undefined;
      const byName = targetOffers.find((o) => o.supplierVariant.name.toLowerCase() === v.name.toLowerCase());
      pvId = byBarcode?.productVariantId ?? byName?.productVariantId ?? (sp.variants.length === 1 && target.variants.length === 1 ? target.variants[0]!.id : undefined);
    }
    if (!pvId || !target.variants.some((t) => t.id === pvId)) { unmatched.push(v.name); continue; }
    pairs.push({ svId: v.id, pvId });
  }
  if (unmatched.length) throw new AppError(422, "VARIANTS_UNMATCHED", `Match these variants by hand: ${unmatched.join(", ")}`);
  await prisma.$transaction(async (tx) => {
    for (const p of pairs) await tx.supplierOffer.create({ data: { supplierVariantId: p.svId, productVariantId: p.pvId, priority: 1, active: true, shippingMinor: null } });
    await tx.supplierProduct.update({ where: { id: sp.id }, data: { productId: target.id, status: "IMPORTED", statusReason: null } });
    await tx.supplierDuplicate.updateMany({ where: { supplierProductId: sp.id, candidateProductId: target.id }, data: { state: "MERGED" } });
    await tx.supplierDuplicate.updateMany({ where: { supplierProductId: sp.id, state: "PENDING", NOT: { candidateProductId: target.id } }, data: { state: "EXCLUDED" } });
  });
  await applyPricingAndStock(sp.id, { settings: settings ?? (await getSettings()), approvePriceMove: true });
  await prisma.supplierProduct.update({ where: { id: sp.id }, data: { status: target.status === "ACTIVE" ? "PUBLISHED" : "IMPORTED" } });
  await logEvent({ level: "INFO", kind: "MERGED", message: `${sp.title} merged into an existing product as another supplier offer`, supplierId: sp.supplierId, supplierProductId: sp.id });
}
