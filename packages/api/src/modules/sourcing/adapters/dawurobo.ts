import { createHash, createHmac, randomUUID } from "node:crypto";
import { AppError } from "../../../lib/errors.js";
import { decimalToMinor } from "../money.js";
import { safeFetch } from "../ssrf.js";
import { NO_CAPABILITIES, type AdapterContext, type ListOptions, type ListPage, type SourceProduct, type SupplierAdapter } from "../types.js";

/**
 * Dawurobo syndicated catalogue ("Safe catalog"), from the official docs (docs.dawurobo.com, read 2026-12-10):
 *   GET /api/v1/safe-catalog/catalog.list?limit=&vendor_id=   at most 200 products, no page parameter
 *   GET /api/v1/safe-catalog/catalog.get?product_id=          one product, or PRODUCT_NOT_FOUND
 * Every request is signed: HMAC-SHA256 with the signing secret over
 * METHOD \n PATHNAME \n QUERY \n SHA256(body) \n TIMESTAMP \n NONCE. Staging and production share the address; the key
 * decides which. Prices are `price_ghs`; stock is only a yes/no `in_stock`. Order placement is NOT implemented: it needs
 * a production key and spends money from the partner wallet. THIS ADAPTER HAS NOT BEEN RUN AGAINST A LIVE DAWUROBO KEY.
 */
const BASE = "https://safe.dawurobo.com";
const PATH = "/api/v1/safe-catalog";
const CAP = 200;

interface DwVariant { variant_id?: string; label?: string; price_ghs?: number; in_stock?: boolean }
interface DwProduct { product_id?: string; vendor_id?: string; title?: string; description?: string; images?: string[]; category?: string | null; variants?: DwVariant[] }

async function get<T>(ctx: AdapterContext, operation: string, params: Record<string, string>): Promise<T> {
  const apiKey = ctx.credentials["apiKey"];
  const secret = ctx.credentials["signingSecret"];
  if (!apiKey || !secret) throw new AppError(400, "CREDENTIALS_MISSING", "The Dawurobo API key and signing secret are both required");
  const url = new URL(`${BASE}${PATH}/${operation}?${new URLSearchParams(params).toString()}`);
  const timestamp = String(Math.floor(ctx.now.getTime() / 1000));
  const nonce = randomUUID();
  const canonical = ["GET", url.pathname, url.search, createHash("sha256").update("").digest("hex"), timestamp, nonce].join("\n");
  const signature = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  const res = await safeFetch(url.toString(), {
    headers: { accept: "application/json", "x-api-key": apiKey, "x-timestamp": timestamp, "x-nonce": nonce, "x-signature": signature },
    maxRedirects: 0, fetchImpl: ctx.fetchImpl, resolve: ctx.resolve,
  });
  let body: { status?: string; code?: string; message?: string; data?: T };
  try {
    body = JSON.parse(res.body.toString("utf8")) as typeof body;
  } catch {
    throw new AppError(502, "SUPPLIER_BAD_RESPONSE", "Dawurobo did not return JSON");
  }
  if (res.status < 400 && body.status === "success" && body.data) return body.data;
  const why = `${body.code ?? `HTTP ${res.status}`}${body.message ? `: ${String(body.message).slice(0, 120)}` : ""}`;
  if (res.status === 429) throw new AppError(429, "SUPPLIER_RATE_LIMITED", `Dawurobo is rate limiting requests (${why})`);
  if (res.status === 401 || res.status === 403) throw new AppError(502, "SUPPLIER_AUTH", `Dawurobo refused the request (${why})`);
  if (body.code === "PRODUCT_NOT_FOUND") throw new AppError(404, "PRODUCT_NOT_FOUND", `Dawurobo no longer offers that product (${why})`);
  throw new AppError(502, "SUPPLIER_ERROR", `Dawurobo error (${why})`);
}

/** "In stock" carries no count. The admin chooses how many units to offer; until then the quantity stays unknown. */
function stockOf(ctx: AdapterContext, v: DwVariant): number | null {
  if (v.in_stock === false) return 0;
  const units = ctx.supplier.settings["inStockUnits"];
  return v.in_stock === true && typeof units === "number" && Number.isInteger(units) && units > 0 ? units : null;
}

/** The vendor's name is deliberately not mapped: who supplies an item is not shown to customers. */
function toProduct(ctx: AdapterContext, p: DwProduct & { product_id: string }): SourceProduct {
  return {
    externalId: p.product_id, title: p.title ?? "", description: p.description ?? "", currency: "GHS", categoryPath: p.category ?? undefined, originCountry: "GH",
    images: (p.images ?? []).filter(Boolean), attributes: {},
    variants: (p.variants ?? []).flatMap((v) => {
      const cost = decimalToMinor(v.price_ghs ?? "");
      if (!v.variant_id || cost === null || cost <= 0n) return [];
      return [{ externalId: v.variant_id, name: v.label || "Default", attributes: {}, costMinor: cost, stock: stockOf(ctx, v) }];
    }),
  };
}

/** Where a catalogue walk has got to: which vendor list (null = the whole catalogue), how far into it, and who is left. */
interface Walk { vendor: string | null; offset: number; rest: string[] | null }

export function createDawuroboAdapter(): SupplierAdapter {
  const fetchList = async (ctx: AdapterContext, vendor: string | null): Promise<DwProduct[]> =>
    (await get<{ products?: DwProduct[] }>(ctx, "catalog.list", { limit: String(CAP), ...(vendor ? { vendor_id: vendor } : {}) })).products ?? [];

  return {
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, listProducts: true, stock: true },
    async healthCheck(ctx) {
      const found = (await fetchList(ctx, null)).length;
      return { ok: true, detail: `Dawurobo accepted the key; ${found}${found >= CAP ? " or more" : ""} product(s) in the catalogue.` };
    },
    async listProducts(ctx, o: ListOptions): Promise<ListPage> {
      const at: Walk = o.cursor ? (JSON.parse(o.cursor) as Walk) : { vendor: null, offset: 0, rest: null };
      const all = await fetchList(ctx, at.vendor);
      // A full response means there may be more than we were shown, so ask each vendor we saw for its own list.
      const rest = at.rest ?? (all.length >= CAP ? [...new Set(all.map((p) => p.vendor_id).filter((v): v is string => !!v))] : []);
      const partial = at.vendor !== null || rest.length > 0;
      const end = at.offset + o.pageSize;
      const [nextVendor, ...later] = rest;
      const next: Walk | null = end < all.length ? { vendor: at.vendor, offset: end, rest } : nextVendor ? { vendor: nextVendor, offset: 0, rest: later } : null;
      const items = all.slice(at.offset, end).flatMap((p) => (p.product_id ? [toProduct(ctx, { ...p, product_id: p.product_id })] : []));
      return { items, next: next ? JSON.stringify(next) : null, partial };
    },
    async getStock(ctx, variants) {
      const out = new Map<string, number | null>();
      const byProduct = new Map<string, string[]>();
      for (const v of variants) byProduct.set(v.productExternalId, [...(byProduct.get(v.productExternalId) ?? []), v.externalId]);
      for (const [productId, ids] of byProduct) {
        let current: DwVariant[] = [];
        try {
          current = (await get<DwProduct>(ctx, "catalog.get", { product_id: productId })).variants ?? [];
        } catch (e) {
          if (!(e instanceof AppError && e.code === "PRODUCT_NOT_FOUND")) throw e;
        }
        for (const id of ids) {
          const v = current.find((x) => x.variant_id === id);
          out.set(id, v ? stockOf(ctx, v) : 0);
        }
      }
      return out;
    },
  };
}
