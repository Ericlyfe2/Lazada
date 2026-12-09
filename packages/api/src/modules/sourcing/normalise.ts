import { createHash } from "node:crypto";
import { assertSafeImageUrl } from "./images.js";
import { isSupplierCurrency } from "./money.js";
import type { SourceProduct, SourceVariant } from "./types.js";

/**
 * Turns an untrusted supplier listing into something safe to store, or says exactly why it cannot be. Nothing is
 * invented: a missing field stays missing (or the listing is refused), and supplier HTML is reduced to plain text so
 * it can never run in the storefront.
 */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: "-", mdash: "-", deg: "°" };

export function htmlToText(input: string, max = 5000): string {
  let t = input
    .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)\s*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]*>/g, " ");
  t = t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e.startsWith("#")) {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(code) && code > 31 && code < 0x10ffff ? String.fromCodePoint(code) : " ";
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const clean = (s: string | undefined, max: number): string | undefined => {
  if (s === undefined) return undefined;
  const v = htmlToText(s, max).replace(/\s+/g, " ").trim();
  return v.length > 0 ? v : undefined;
};

export interface NormalisedProduct extends Omit<SourceProduct, "variants" | "images"> {
  images: string[];
  variants: SourceVariant[];
  contentHash: string;
  warnings: string[];
}

export type NormaliseResult = { ok: true; product: NormalisedProduct } | { ok: false; reasons: string[] };

const MAX_VARIANTS = 100;

export function normaliseProduct(raw: SourceProduct): NormaliseResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  const title = clean(raw.title, 200);
  if (!title || title.length < 3) reasons.push("missing or too short title");
  const currency = (raw.currency ?? "").trim().toUpperCase();
  if (!isSupplierCurrency(currency)) reasons.push(`unsupported currency "${currency.slice(0, 8)}"`);
  if (!raw.externalId || String(raw.externalId).length > 200) reasons.push("missing supplier product id");

  const images: string[] = [];
  for (const url of raw.images ?? []) {
    const ok = assertSafeImageUrl(url);
    if (ok && !images.includes(ok)) images.push(ok);
    else if (!ok) warnings.push("an image URL was refused (not a public https image)");
    if (images.length >= 10) break;
  }
  if (images.length === 0) reasons.push("no usable image");

  const variants: SourceVariant[] = [];
  const seen = new Set<string>();
  for (const v of (raw.variants ?? []).slice(0, MAX_VARIANTS)) {
    if (!v.externalId || seen.has(v.externalId)) {
      warnings.push("a variant without a unique id was skipped");
      continue;
    }
    if (typeof v.costMinor !== "bigint" || v.costMinor <= 0n) {
      warnings.push(`variant ${v.externalId.slice(0, 40)} has no valid price and was skipped`);
      continue;
    }
    seen.add(v.externalId);
    const name = clean(v.name, 120) ?? "Default";
    const stock = v.stock === null || v.stock === undefined ? null : Number.isFinite(v.stock) && v.stock >= 0 ? Math.floor(v.stock) : null;
    const img = v.imageUrl ? assertSafeImageUrl(v.imageUrl) : null;
    variants.push({
      externalId: v.externalId,
      sku: clean(v.sku, 80),
      barcode: v.barcode && /^\d{8,14}$/.test(v.barcode.trim()) ? v.barcode.trim() : undefined,
      name,
      attributes: Object.fromEntries(Object.entries(v.attributes ?? {}).slice(0, 12).map(([k, val]) => [clean(k, 40) ?? "", clean(String(val), 80) ?? ""]).filter(([k, val]) => k && val)),
      costMinor: v.costMinor,
      stock,
      weightGrams: v.weightGrams && v.weightGrams > 0 && v.weightGrams < 1_000_000 ? Math.floor(v.weightGrams) : undefined,
      imageUrl: img ?? undefined,
    });
  }
  if (variants.length === 0) reasons.push("no variant with a valid price");
  if ((raw.variants ?? []).length > MAX_VARIANTS) warnings.push(`only the first ${MAX_VARIANTS} variants were kept`);

  if (reasons.length > 0) return { ok: false, reasons };

  const description = htmlToText(raw.description ?? "", 5000);
  if (description.length < 10) warnings.push("description is missing or very short");
  const attributes = Object.fromEntries(Object.entries(raw.attributes ?? {}).slice(0, 30).map(([k, val]) => [clean(k, 60) ?? "", clean(String(val), 200) ?? ""]).filter(([k, val]) => k && val));
  const barcode = raw.barcode && /^\d{8,14}$/.test(raw.barcode.trim()) ? raw.barcode.trim() : undefined;
  const sourceUrl = raw.sourceUrl && /^https:\/\//i.test(raw.sourceUrl) && raw.sourceUrl.length < 500 ? raw.sourceUrl : undefined;

  const product: NormalisedProduct = {
    externalId: String(raw.externalId),
    externalSku: clean(raw.externalSku, 80),
    title: title ?? "",
    description,
    brand: clean(raw.brand, 80),
    barcode,
    categoryPath: clean(raw.categoryPath, 300),
    sourceUrl,
    currency,
    images,
    attributes,
    variants,
    originCountry: raw.originCountry && /^[A-Za-z]{2}$/.test(raw.originCountry) ? raw.originCountry.toUpperCase() : undefined,
    shipDaysMin: raw.shipDaysMin && raw.shipDaysMin > 0 && raw.shipDaysMin < 200 ? Math.floor(raw.shipDaysMin) : undefined,
    shipDaysMax: raw.shipDaysMax && raw.shipDaysMax > 0 && raw.shipDaysMax < 400 ? Math.floor(raw.shipDaysMax) : undefined,
    updatedAt: raw.updatedAt,
    contentHash: "",
    warnings,
  };
  product.contentHash = hashProduct(product);
  return { ok: true, product };
}

/** Stable hash of the fields that matter, so an unchanged listing is recognised and not rewritten. Stock is excluded. */
export function hashProduct(p: Pick<NormalisedProduct, "title" | "description" | "brand" | "categoryPath" | "images" | "variants" | "currency">): string {
  const h = createHash("sha256");
  h.update(JSON.stringify([p.title, p.description, p.brand ?? "", p.categoryPath ?? "", p.currency, p.images, p.variants.map((v) => [v.externalId, v.sku ?? "", v.name, v.costMinor.toString(), v.attributes])]));
  return h.digest("hex");
}
