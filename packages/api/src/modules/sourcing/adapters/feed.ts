import { AppError } from "../../../lib/errors.js";
import { decimalToMinor } from "../money.js";
import { safeFetch } from "../ssrf.js";
import { child, childrenNamed, parseXml, textOf, type XmlNode } from "../xml.js";
import { NO_CAPABILITIES, type AdapterContext, type ListOptions, type ListPage, type SourceProduct, type SourceVariant, type SupplierAdapter } from "../types.js";

/**
 * Lazaada's documented supplier feed, in CSV or JSON. Ghanaian wholesalers who have no API can publish (or upload)
 * a file in this format and go through exactly the same validation and import rules as an API supplier.
 *
 * XML: <feed><product><id/><title/><description/><brand/><barcode/><category/><currency/><source_url/><origin_country/>
 *   <ship_days_min/><ship_days_max/><images><image>https://…</image></images><variants><variant><id/><sku/><name/><barcode/>
 *   <price/><stock/><weight_grams/><image/><options><option name="Colour">Black</option></options></variant></variants></product></feed>
 *   DOCTYPE and ENTITY declarations are refused (see xml.ts).
 * CSV columns (one row per variant; rows with the same `id` form one product):
 *   id, title, description, brand, barcode, category, currency, image_urls (separated by |), source_url,
 *   origin_country, ship_days_min, ship_days_max, variant_id, variant_sku, variant_name, variant_barcode, price,
 *   stock, weight_grams, variant_image, option_1_name, option_1_value, option_2_name, option_2_value
 * JSON: { "products": [ { id, title, description, brand, category, currency, images: [], variants: [ { id, sku,
 *   name, price, stock, options: { Colour: "Black" } } ] } ] }
 * Prices are plain decimals ("12.50"). A blank stock means "not reported", never zero.
 */
const MAX_ROWS = 50_000;
const MAX_FEED_BYTES = 8 * 1024 * 1024;

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 1; } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i += 1;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS + 1) throw new AppError(413, "FEED_TOO_LARGE", `The feed has more than ${MAX_ROWS} rows`);
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const num = (v: string | undefined): number | undefined => {
  if (!v || !/^\d{1,7}$/.test(v.trim())) return undefined;
  return Number(v.trim());
};

export function productsFromCsv(text: string): SourceProduct[] {
  const rows = parseCsv(text);
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  if (!head.includes("id") || !head.includes("title") || !head.includes("price")) throw new AppError(400, "FEED_COLUMNS", "The CSV needs at least the columns id, title and price");
  const idx = (n: string): number => head.indexOf(n);
  const get = (r: string[], n: string): string | undefined => {
    const i = idx(n);
    const v = i >= 0 ? r[i]?.trim() : undefined;
    return v === "" ? undefined : v;
  };
  const byId = new Map<string, SourceProduct>();
  rows.slice(1).forEach((r, n) => {
    const id = get(r, "id");
    if (!id) return;
    let p = byId.get(id);
    if (!p) {
      p = {
        externalId: id, title: get(r, "title") ?? "", description: get(r, "description") ?? "", brand: get(r, "brand"), barcode: get(r, "barcode"),
        categoryPath: get(r, "category"), sourceUrl: get(r, "source_url"), currency: (get(r, "currency") ?? "").toUpperCase(),
        images: (get(r, "image_urls") ?? "").split("|").map((x) => x.trim()).filter(Boolean), attributes: {}, variants: [],
        originCountry: get(r, "origin_country"), shipDaysMin: num(get(r, "ship_days_min")), shipDaysMax: num(get(r, "ship_days_max")),
      };
      byId.set(id, p);
    }
    const attrs: Record<string, string> = {};
    for (const k of ["1", "2"]) {
      const name = get(r, `option_${k}_name`);
      const val = get(r, `option_${k}_value`);
      if (name && val) attrs[name] = val;
    }
    const cost = decimalToMinor(get(r, "price") ?? "");
    const stockText = get(r, "stock");
    const v: SourceVariant = {
      externalId: get(r, "variant_id") ?? `${id}:${n + 1}`, sku: get(r, "variant_sku"), barcode: get(r, "variant_barcode"),
      name: get(r, "variant_name") ?? (Object.values(attrs).join("-") || "Default"), attributes: attrs,
      costMinor: cost ?? 0n, stock: stockText !== undefined && /^\d{1,9}$/.test(stockText) ? Number(stockText) : null,
      weightGrams: num(get(r, "weight_grams")), imageUrl: get(r, "variant_image"),
    };
    p.variants.push(v);
  });
  return [...byId.values()];
}

export function productsFromJson(text: string): SourceProduct[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AppError(400, "FEED_JSON_INVALID", "The feed is not valid JSON");
  }
  const list = Array.isArray(data) ? data : (data as { products?: unknown } | null)?.products;
  if (!Array.isArray(list)) throw new AppError(400, "FEED_JSON_SHAPE", 'Expected { "products": [...] }');
  return productsFromRecords(list as Record<string, unknown>[]);
}

/** The shared mapping from a JSON-shaped record (what JSON feeds and converted XML feeds both produce) to a product. */
function productsFromRecords(list: Record<string, unknown>[]): SourceProduct[] {
  const s = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : typeof v === "number" ? String(v) : undefined);
  return list.slice(0, MAX_ROWS).filter((raw) => raw && typeof raw === "object").map((raw) => ({
    externalId: s(raw["id"]) ?? "", title: s(raw["title"]) ?? "", description: s(raw["description"]) ?? "", brand: s(raw["brand"]), barcode: s(raw["barcode"]),
    categoryPath: s(raw["category"]), sourceUrl: s(raw["source_url"]), currency: (s(raw["currency"]) ?? "").toUpperCase(),
    images: Array.isArray(raw["images"]) ? (raw["images"] as unknown[]).filter((x): x is string => typeof x === "string") : [], attributes: {},
    originCountry: s(raw["origin_country"]), shipDaysMin: num(s(raw["ship_days_min"])), shipDaysMax: num(s(raw["ship_days_max"])),
    variants: (Array.isArray(raw["variants"]) ? (raw["variants"] as Record<string, unknown>[]) : []).map((v, i) => {
      const opts = typeof v["options"] === "object" && v["options"] ? Object.fromEntries(Object.entries(v["options"] as Record<string, unknown>).map(([k, x]) => [k, String(x)])) : {};
      const stock = v["stock"];
      return {
        externalId: s(v["id"]) ?? `${s(raw["id"]) ?? "x"}:${i + 1}`, sku: s(v["sku"]), barcode: s(v["barcode"]), name: s(v["name"]) ?? (Object.values(opts).join("-") || "Default"),
        attributes: opts, costMinor: decimalToMinor(s(v["price"]) ?? "") ?? 0n, stock: typeof stock === "number" && Number.isInteger(stock) && stock >= 0 ? stock : null,
        weightGrams: typeof v["weight_grams"] === "number" ? v["weight_grams"] : undefined, imageUrl: s(v["image"]),
      } satisfies SourceVariant;
    }),
  }));
}

const asNumber = (t: string | undefined): number | string | undefined => (t !== undefined && /^\d{1,9}$/.test(t) ? Number(t) : t);

function recordFromXml(p: XmlNode): Record<string, unknown> {
  const rec: Record<string, unknown> = {};
  for (const c of p.children) if (c.name !== "images" && c.name !== "variants" && c.children.length === 0) rec[c.name] = textOf(c);
  const imgs = child(p, "images");
  rec["images"] = imgs ? imgs.children.map(textOf).filter((x): x is string => !!x) : [];
  const vs = child(p, "variants");
  rec["variants"] = vs ? childrenNamed(vs, "variant").map((v) => {
    const r: Record<string, unknown> = {};
    for (const c of v.children) if (c.name !== "options" && c.children.length === 0) r[c.name] = textOf(c);
    r["stock"] = asNumber(textOf(child(v, "stock")));
    r["weight_grams"] = asNumber(textOf(child(v, "weight_grams")));
    const opts = child(v, "options");
    r["options"] = opts ? Object.fromEntries(opts.children.map((o) => [o.attrs["name"] ?? o.name, textOf(o) ?? ""]).filter(([k, val]) => !!k && !!val)) : {};
    return r;
  }) : [];
  return rec;
}

export function productsFromXml(text: string): SourceProduct[] {
  const root = parseXml(text);
  const list = root.name === "product" ? [root] : root.children.filter((c) => c.name === "product").length ? childrenNamed(root, "product") : (child(root, "products") ? childrenNamed(child(root, "products")!, "product") : []);
  if (list.length === 0) throw new AppError(400, "FEED_XML_SHAPE", "Expected <feed><product>…</product></feed>");
  return productsFromRecords(list.map((p) => {
    const r = recordFromXml(p);
    r["ship_days_min"] = asNumber(textOf(child(p, "ship_days_min")));
    r["ship_days_max"] = asNumber(textOf(child(p, "ship_days_max")));
    return r;
  }));
}

export type FeedFormat = "csv" | "json" | "xml";
export function parseFeed(format: FeedFormat, text: string): SourceProduct[] {
  return format === "csv" ? productsFromCsv(text) : format === "xml" ? productsFromXml(text) : productsFromJson(text);
}

export function createFeedAdapter(format: FeedFormat): SupplierAdapter {
  async function load(ctx: AdapterContext): Promise<SourceProduct[]> {
    // a file an admin uploaded wins over the URL: it is what they chose to publish, and the screen says which one is in use
    const upload = await ctx.loadUpload?.();
    if (upload) return parseFeed(upload.format, upload.text);
    const url = ctx.supplier.endpointUrl;
    if (!url) throw new AppError(400, "FEED_URL_MISSING", "This supplier has no feed URL and no uploaded file. Add a feed URL or upload a file.");
    const headers: Record<string, string> = { accept: format === "csv" ? "text/csv, text/plain" : format === "xml" ? "application/xml, text/xml" : "application/json" };
    if (ctx.credentials["bearerToken"]) headers["authorization"] = `Bearer ${ctx.credentials["bearerToken"]}`;
    const res = await safeFetch(url, { headers, maxBytes: MAX_FEED_BYTES, resolve: ctx.resolve, fetchImpl: ctx.fetchImpl });
    if (res.status === 401 || res.status === 403) throw new AppError(502, "SUPPLIER_AUTH", "The supplier refused the feed credentials");
    if (res.status >= 400) throw new AppError(502, "SUPPLIER_ERROR", `The supplier feed answered HTTP ${res.status}`);
    const text = res.body.toString("utf8");
    return parseFeed(format, text);
  }
  return {
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, listProducts: true, stock: true, incrementalSync: false },
    async healthCheck(ctx) {
      const items = await load(ctx);
      return { ok: true, detail: `Feed reachable: ${items.length} product(s).` };
    },
    async listProducts(ctx, o: ListOptions): Promise<ListPage> {
      const all = await load(ctx);
      const start = o.cursor ? Number(o.cursor) : 0;
      const items = all.slice(start, start + o.pageSize);
      const next = start + o.pageSize < all.length ? String(start + o.pageSize) : null;
      return { items, next, total: all.length };
    },
    async getStock(ctx, variants) {
      const all = await load(ctx);
      const map = new Map<string, number | null>();
      const want = new Set(variants.map((v) => v.externalId));
      for (const p of all) for (const v of p.variants) if (want.has(v.externalId)) map.set(v.externalId, v.stock);
      return map;
    },
  };
}
