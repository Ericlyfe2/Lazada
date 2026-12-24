/**
 * Duplicate detection. Signals, strongest first: the same supplier product, the same barcode (GTIN), then brand +
 * model + a normalised title. A near-identical title alone is only ever a POSSIBLE match, and any difference in
 * variants or specifications blocks a merge: similar names are not the same product.
 */
export type Confidence = "EXACT" | "LIKELY" | "POSSIBLE" | "DISTINCT";

export interface Comparable {
  title: string;
  brand?: string | null | undefined;
  barcode?: string | null | undefined;
  /** barcodes of every variant */
  barcodes?: string[] | undefined;
  /** variant option names, e.g. ["Black-XL", "Red-S"] */
  options?: string[] | undefined;
  model?: string | null | undefined;
}

const STOP = new Set(["the", "a", "an", "and", "for", "with", "of", "new", "in", "to", "free", "shipping", "hot", "sale", "best", "original"]);

export function titleTokens(title: string): string[] {
  // "WH-1000XM5" and "WH1000XM5" must be one token, so hyphens between alphanumerics are closed up first.
  return title.toLowerCase().normalize("NFKD").replace(/(?<=[a-z0-9])-(?=[a-z0-9])/g, "").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((t) => t.length > 0 && !STOP.has(t));
}

/** A model code looks like letters+digits mixed (e.g. "WH-1000XM5", "A2894"): the strongest part of a title. */
export function modelOf(title: string): string | null {
  const m = title.match(/\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9][A-Z0-9-]{2,}\b/i);
  return m ? m[0].toUpperCase().replace(/-/g, "") : null;
}

export function jaccard(a: string[], b: string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/** Sizes and capacities a title states, e.g. "512gb", "1tb", "20000mah", "1.5l". Two titles naming different ones are different products. */
export function sizesOf(title: string): Set<string> {
  const out = new Set<string>();
  for (const m of title.toLowerCase().matchAll(/(?<![a-z0-9.])(\d+(?:\.\d+)?)\s?(tb|gb|mb|mah|wh|w|ml|l|oz|qt|gal|kg|g|lb|mm|cm|in|inch|ft)(?![a-z0-9])/g)) {
    out.add(`${Number(m[1])}${m[2] === "inch" ? "in" : m[2]}`);
  }
  return out;
}

const COLOURS = new Set(["black", "white", "grey", "gray", "silver", "gold", "rose", "blue", "navy", "red", "green", "pink", "purple", "violet", "lavender", "orange", "yellow", "brown", "beige", "cream", "turquoise", "teal", "pearl", "graphite", "titanium", "burgundy", "coral", "mint", "olive", "carbon"]);

/** Colour words a title names. Two titles naming different colours are different listings (each colour is its own product here). */
export function coloursOf(title: string): Set<string> {
  return new Set(titleTokens(title).map((t) => (t === "gray" ? "grey" : t)).filter((t) => COLOURS.has(t)));
}

const differ = (a: Set<string>, b: Set<string>): boolean => a.size > 0 && b.size > 0 && (a.size !== b.size || [...a].some((x) => !b.has(x)));

export interface Match {
  confidence: Confidence;
  score: number;
  reason: string;
}

export function compare(a: Comparable, b: Comparable): Match {
  const barA = new Set([...(a.barcodes ?? []), ...(a.barcode ? [a.barcode] : [])]);
  const barB = new Set([...(b.barcodes ?? []), ...(b.barcode ? [b.barcode] : [])]);
  for (const x of barA) {
    if (barB.has(x)) return { confidence: "EXACT", score: 100, reason: `same barcode ${x}` };
  }
  // Different variants or options mean different products, whatever the title says.
  const optA = new Set((a.options ?? []).map((o) => o.toLowerCase()));
  const optB = new Set((b.options ?? []).map((o) => o.toLowerCase()));
  const optionsDiffer = optA.size > 0 && optB.size > 0 && ![...optA].some((o) => optB.has(o));
  const sim = jaccard(titleTokens(a.title), titleTokens(b.title));
  const brandSame = !!a.brand && !!b.brand && a.brand.trim().toLowerCase() === b.brand.trim().toLowerCase();
  const brandClash = !!a.brand && !!b.brand && !brandSame;
  const mA = a.model ?? modelOf(a.title);
  const mB = b.model ?? modelOf(b.title);
  const modelSame = !!mA && !!mB && mA === mB;
  const modelClash = !!mA && !!mB && mA !== mB;
  if (brandClash || modelClash) return { confidence: "DISTINCT", score: Math.round(sim * 40), reason: brandClash ? "different brands" : "different model codes" };
  if (optionsDiffer) return { confidence: "DISTINCT", score: Math.round(sim * 40), reason: "different variant options" };
  // "Steam Deck OLED 512GB" and "... 1TB", or a white and a black controller, share brand and model but are not one product.
  if (differ(sizesOf(a.title), sizesOf(b.title))) return { confidence: "DISTINCT", score: Math.round(sim * 40), reason: "different size or capacity" };
  if (differ(coloursOf(a.title), coloursOf(b.title))) return { confidence: "DISTINCT", score: Math.round(sim * 40), reason: "different colours" };
  if (brandSame && modelSame && sim >= 0.5) return { confidence: "LIKELY", score: 90, reason: "same brand, model code and similar title" };
  if (modelSame && sim >= 0.6) return { confidence: "LIKELY", score: 80, reason: "same model code and similar title" };
  if (sim >= 0.85) return { confidence: "POSSIBLE", score: Math.round(60 + (sim - 0.85) * 100), reason: "very similar title (no barcode or model code to confirm)" };
  return { confidence: "DISTINCT", score: Math.round(sim * 60), reason: "titles differ" };
}
