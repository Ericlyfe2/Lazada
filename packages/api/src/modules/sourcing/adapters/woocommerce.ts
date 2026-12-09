import { AppError } from "../../../lib/errors.js";
import { decimalToMinor } from "../money.js";
import { safeFetch } from "../ssrf.js";
import { NO_CAPABILITIES, type AdapterContext, type ListOptions, type ListPage, type SourceProduct, type SourceVariant, type SupplierAdapter } from "../types.js";

/**
 * WooCommerce REST API v3 (`/wp-json/wc/v3`), read-only. Authentication is HTTP Basic with a consumer key and secret
 * created by the store owner (Settings > Advanced > REST API) over https. Only stores whose owner has agreed to supply
 * Lazaada should be connected. Order placement is deliberately NOT implemented: Woo has no dropshipping order contract.
 */
interface WooImage { src?: string }
interface WooProduct {
  id: number; name?: string; sku?: string; description?: string; short_description?: string; price?: string; regular_price?: string;
  stock_quantity?: number | null; manage_stock?: boolean; stock_status?: string; images?: WooImage[]; categories?: { name?: string }[];
  attributes?: { name?: string; options?: string[] }[]; type?: string; permalink?: string; date_modified_gmt?: string; weight?: string;
  brands?: { name?: string }[]; variations?: number[];
}
interface WooVariation { id: number; sku?: string; price?: string; stock_quantity?: number | null; manage_stock?: boolean; stock_status?: string; image?: WooImage; attributes?: { name?: string; option?: string }[]; weight?: string }

function base(ctx: AdapterContext): string {
  const u = ctx.supplier.endpointUrl;
  if (!u) throw new AppError(400, "ENDPOINT_MISSING", "The store address is missing");
  return u.replace(/\/+$/, "");
}

async function get<T>(ctx: AdapterContext, path: string): Promise<{ data: T; headers: Headers }> {
  const key = ctx.credentials["consumerKey"];
  const secret = ctx.credentials["consumerSecret"];
  if (!key || !secret) throw new AppError(400, "CREDENTIALS_MISSING", "Consumer key and secret are required");
  const res = await safeFetch(`${base(ctx)}/wp-json/wc/v3${path}`, {
    headers: { accept: "application/json", authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}` },
    resolve: ctx.resolve, fetchImpl: ctx.fetchImpl,
  });
  if (res.status === 401 || res.status === 403) throw new AppError(502, "SUPPLIER_AUTH", "The store refused the API credentials");
  if (res.status === 429) throw new AppError(429, "SUPPLIER_RATE_LIMITED", "The store is rate limiting requests");
  if (res.status >= 400) throw new AppError(502, "SUPPLIER_ERROR", `The store answered HTTP ${res.status}`);
  try {
    return { data: JSON.parse(res.body.toString("utf8")) as T, headers: res.headers };
  } catch {
    throw new AppError(502, "SUPPLIER_BAD_RESPONSE", "The store did not return JSON");
  }
}

const stockOf = (x: { manage_stock?: boolean; stock_quantity?: number | null; stock_status?: string }): number | null => {
  if (x.manage_stock && typeof x.stock_quantity === "number") return Math.max(0, x.stock_quantity);
  if (x.stock_status === "outofstock") return 0;
  return null; // "instock" without a count is not a quantity we can sell against
};

export function createWooAdapter(): SupplierAdapter {
  return {
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, listProducts: true, search: true, stock: true, incrementalSync: true },
    async healthCheck(ctx) {
      const { headers } = await get<unknown[]>(ctx, "/products?per_page=1");
      return { ok: true, detail: `Store reachable; ${headers.get("x-wp-total") ?? "?"} product(s) reported.` };
    },
    async listProducts(ctx, o: ListOptions): Promise<ListPage> {
      const currency = String(ctx.supplier.settings["currency"] ?? "").toUpperCase();
      if (!currency) throw new AppError(400, "CURRENCY_MISSING", "Set the store currency in the supplier settings first");
      const page = o.cursor ? Number(o.cursor) : 1;
      const q = new URLSearchParams({ per_page: String(Math.min(o.pageSize, 100)), page: String(page), status: "publish" });
      if (o.modifiedSince) q.set("modified_after", o.modifiedSince.toISOString());
      if (o.keyword) q.set("search", o.keyword);
      const { data, headers } = await get<WooProduct[]>(ctx, `/products?${q.toString()}`);
      const items: SourceProduct[] = [];
      for (const p of data) {
        const baseVariants: SourceVariant[] = [];
        if (p.type === "variable" && (p.variations?.length ?? 0) > 0) {
          const vs = (await get<WooVariation[]>(ctx, `/products/${p.id}/variations?per_page=100`)).data;
          for (const v of vs) {
            const cost = decimalToMinor(v.price ?? "");
            if (cost === null) continue;
            const attrs = Object.fromEntries((v.attributes ?? []).filter((a) => a.name && a.option).map((a) => [a.name as string, a.option as string]));
            baseVariants.push({ externalId: String(v.id), sku: v.sku || undefined, name: Object.values(attrs).join("-") || "Default", attributes: attrs, costMinor: cost, stock: stockOf(v), imageUrl: v.image?.src });
          }
        } else {
          const cost = decimalToMinor(p.price ?? p.regular_price ?? "");
          if (cost !== null) baseVariants.push({ externalId: String(p.id), sku: p.sku || undefined, name: "Default", attributes: {}, costMinor: cost, stock: stockOf(p) });
        }
        items.push({
          externalId: String(p.id), externalSku: p.sku || undefined, title: p.name ?? "", description: `${p.short_description ?? ""}\n${p.description ?? ""}`,
          brand: p.brands?.[0]?.name, categoryPath: p.categories?.map((c) => c.name).filter(Boolean).join(" > "), sourceUrl: p.permalink, currency,
          images: (p.images ?? []).map((i) => i.src ?? "").filter(Boolean), attributes: Object.fromEntries((p.attributes ?? []).filter((a) => a.name && a.options?.length).map((a) => [a.name as string, (a.options ?? []).join(", ")])),
          variants: baseVariants, updatedAt: p.date_modified_gmt ? `${p.date_modified_gmt}Z` : undefined,
        });
      }
      const pages = Number(headers.get("x-wp-totalpages") ?? "1");
      const total = Number(headers.get("x-wp-total") ?? "0");
      return { items, next: page < pages ? String(page + 1) : null, total: total || undefined };
    },
    async getStock(ctx, variants) {
      const out = new Map<string, number | null>();
      for (const v of variants) {
        // A variation lives under its product; a simple product is its own "variant" (same id).
        const path = v.productExternalId === v.externalId ? `/products/${v.productExternalId}` : `/products/${v.productExternalId}/variations/${v.externalId}`;
        out.set(v.externalId, stockOf((await get<WooProduct>(ctx, path)).data));
      }
      return out;
    },
  };
}
