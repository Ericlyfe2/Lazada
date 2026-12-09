import { AppError } from "../../../lib/errors.js";
import { decimalToMinor } from "../money.js";
import { safeFetch } from "../ssrf.js";
import { NO_CAPABILITIES, type AdapterContext, type ListOptions, type ListPage, type SourceProduct, type SourceVariant, type SupplierAdapter } from "../types.js";

/**
 * Shopify GraphQL Admin API, read-only (catalogue and stock). From shopify.dev/docs/api/admin-graphql: one endpoint,
 * `POST https://{store}.myshopify.com/admin/api/{version}/graphql.json`, header `X-Shopify-Access-Token`, cost-based
 * rate limits, a single query may cost at most 1000 points, connections return at most 250 nodes. The token comes from an
 * app the store owner installed (scopes read_products and read_inventory). The REST product API is not used: it is deprecated.
 *
 * Order placement is deliberately NOT implemented: a Shopify store has no supplier-order contract. Placing an order
 * would mean creating a draft order in someone else's shop, which only makes sense under a written agreement with them.
 * THIS ADAPTER HAS NOT BEEN RUN AGAINST A LIVE STORE: no store and no access token were available.
 */
const DEFAULT_VERSION = "2025-07";
/** Kept small so that one page stays well under Shopify's 1000-point cap on a single query. */
const PAGE_PRODUCTS = 6;
const VARIANTS_PER_PAGE = 25;
const MAX_VARIANT_PAGES = 8;
const GID_VARIANT = /^gid:\/\/shopify\/ProductVariant\/\d{1,20}$/;
const GID_PRODUCT = /^gid:\/\/shopify\/Product\/\d{1,20}$/;

const VARIANT_FIELDS = "id sku barcode title price inventoryQuantity inventoryItem { tracked } selectedOptions { name value }";
const PRODUCT_FIELDS = `id title descriptionHtml vendor productType onlineStoreUrl updatedAt
  media(first: 6) { nodes { ... on MediaImage { image { url } } } }
  variants(first: ${VARIANTS_PER_PAGE}) { pageInfo { hasNextPage endCursor } nodes { ${VARIANT_FIELDS} } }`;

interface GqlVariant { id?: string; sku?: string | null; barcode?: string | null; title?: string; price?: string; inventoryQuantity?: number | null; inventoryItem?: { tracked?: boolean } | null; selectedOptions?: { name?: string; value?: string }[] }
interface GqlProduct {
  id?: string; title?: string; descriptionHtml?: string; vendor?: string; productType?: string; onlineStoreUrl?: string | null; updatedAt?: string;
  media?: { nodes?: ({ image?: { url?: string } } | null)[] }; variants?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: GqlVariant[] };
}
interface GqlResponse<T> { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] }

/** The store host, accepted only as `something.myshopify.com`, so the access token can never be sent to another site. */
function host(ctx: AdapterContext): string {
  const raw = ctx.supplier.endpointUrl;
  if (!raw) throw new AppError(400, "ENDPOINT_MISSING", "The store address is missing");
  let h: string;
  try { h = new URL(raw).hostname.toLowerCase(); } catch { throw new AppError(400, "ENDPOINT_INVALID", "The store address is not a valid web address"); }
  if (!/^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(h)) throw new AppError(400, "ENDPOINT_INVALID", "Use the store's own address, for example https://your-store.myshopify.com");
  return h;
}

function version(ctx: AdapterContext): string {
  const v = ctx.supplier.settings["apiVersion"];
  return typeof v === "string" && /^\d{4}-(01|04|07|10)$/.test(v) ? v : DEFAULT_VERSION;
}

async function gql<T>(ctx: AdapterContext, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const token = ctx.credentials["accessToken"];
  if (!token) throw new AppError(400, "CREDENTIALS_MISSING", "The Shopify access token is required");
  const res = await safeFetch(`https://${host(ctx)}/admin/api/${version(ctx)}/graphql.json`, {
    method: "POST", body: JSON.stringify({ query, variables }),
    headers: { accept: "application/json", "content-type": "application/json", "x-shopify-access-token": token },
    resolve: ctx.resolve, fetchImpl: ctx.fetchImpl,
  });
  if (res.status === 401 || res.status === 403) throw new AppError(502, "SUPPLIER_AUTH", "Shopify refused the access token");
  if (res.status === 429) throw new AppError(429, "SUPPLIER_RATE_LIMITED", "Shopify is rate limiting requests");
  if (res.status === 402 || res.status === 423) throw new AppError(502, "SUPPLIER_ERROR", "The Shopify store is unavailable (frozen or locked)");
  if (res.status === 404) throw new AppError(502, "SUPPLIER_ERROR", "Shopify could not find that store or API version");
  if (res.status >= 400) throw new AppError(502, "SUPPLIER_ERROR", `Shopify answered HTTP ${res.status}`);
  let body: GqlResponse<T>;
  try { body = JSON.parse(res.body.toString("utf8")) as GqlResponse<T>; } catch { throw new AppError(502, "SUPPLIER_BAD_RESPONSE", "Shopify did not return JSON"); }
  const first = body.errors?.[0];
  if (first) {
    const code = first.extensions?.code ?? "";
    if (code === "THROTTLED") throw new AppError(429, "SUPPLIER_RATE_LIMITED", "Shopify is rate limiting requests");
    if (code === "ACCESS_DENIED") throw new AppError(502, "SUPPLIER_AUTH", "The Shopify token is missing a permission (it needs read_products and read_inventory)");
    if (code === "MAX_COST_EXCEEDED") throw new AppError(502, "SUPPLIER_ERROR", "Shopify refused the query as too expensive");
    throw new AppError(502, "SUPPLIER_ERROR", `Shopify error: ${String(first.message ?? code).slice(0, 140)}`);
  }
  if (!body.data) throw new AppError(502, "SUPPLIER_BAD_RESPONSE", "Shopify returned no data");
  return body.data;
}

const stockOf = (v: GqlVariant): number | null => {
  // Untracked inventory has no real count behind it, so it is unknown, never a number we could oversell against.
  if (v.inventoryItem?.tracked !== true || typeof v.inventoryQuantity !== "number" || !Number.isFinite(v.inventoryQuantity)) return null;
  return Math.max(0, Math.trunc(v.inventoryQuantity));
};

function variantOf(v: GqlVariant): SourceVariant | null {
  const cost = decimalToMinor(v.price ?? "");
  if (!v.id || cost === null) return null;
  const attrs = Object.fromEntries((v.selectedOptions ?? []).filter((o) => o.name && o.value && !(o.name === "Title" && o.value === "Default Title")).map((o) => [o.name as string, o.value as string]));
  return { externalId: v.id, sku: v.sku || undefined, barcode: v.barcode || undefined, name: Object.values(attrs).join("-") || "Default", attributes: attrs, costMinor: cost, stock: stockOf(v) };
}

/** Pages beyond the first 25 variants of a product, so a product with many variants is never silently cut short. */
async function moreVariants(ctx: AdapterContext, productId: string, after: string | null | undefined): Promise<GqlVariant[]> {
  const out: GqlVariant[] = [];
  let cursor = after;
  for (let i = 0; cursor && i < MAX_VARIANT_PAGES; i += 1) {
    const d = await gql<{ product: { variants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlVariant[] } } | null }>(ctx,
      `query($id: ID!, $after: String) { product(id: $id) { variants(first: ${VARIANTS_PER_PAGE}, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${VARIANT_FIELDS} } } } }`, { id: productId, after: cursor });
    const page = d.product?.variants;
    if (!page) break;
    out.push(...(page.nodes ?? []));
    cursor = page.pageInfo?.hasNextPage ? page.pageInfo.endCursor : null;
  }
  return out;
}

async function toProduct(ctx: AdapterContext, p: GqlProduct, currency: string): Promise<SourceProduct | null> {
  if (!p.id) return null;
  const nodes = [...(p.variants?.nodes ?? [])];
  if (p.variants?.pageInfo?.hasNextPage) nodes.push(...(await moreVariants(ctx, p.id, p.variants.pageInfo.endCursor)));
  return {
    externalId: p.id, title: p.title ?? "", description: p.descriptionHtml ?? "", brand: p.vendor || undefined, categoryPath: p.productType || undefined,
    sourceUrl: p.onlineStoreUrl || undefined, currency,
    images: (p.media?.nodes ?? []).map((m) => m?.image?.url ?? "").filter(Boolean), attributes: {},
    variants: nodes.map(variantOf).filter((v): v is SourceVariant => v !== null), updatedAt: p.updatedAt,
  };
}

export function createShopifyAdapter(): SupplierAdapter {
  return {
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, listProducts: true, stock: true, incrementalSync: true },
    async healthCheck(ctx) {
      const d = await gql<{ shop: { name: string; currencyCode: string }; productsCount?: { count: number } | null }>(ctx, "{ shop { name currencyCode } productsCount { count } }");
      const want = String(ctx.supplier.settings["currency"] ?? "").toUpperCase();
      if (want && want !== d.shop.currencyCode) return { ok: false, detail: `The store sells in ${d.shop.currencyCode}, but this supplier is set to ${want}. Prices are read in the store's currency.` };
      return { ok: true, detail: `Store "${d.shop.name}" reachable (${d.shop.currencyCode}); ${d.productsCount?.count ?? "?"} product(s) reported. Stock needs the read_inventory permission.` };
    },
    async listProducts(ctx, o: ListOptions): Promise<ListPage> {
      const filter = ["status:active", ...(o.modifiedSince ? [`updated_at:>'${o.modifiedSince.toISOString()}'`] : [])].join(" ");
      const d = await gql<{ shop: { currencyCode: string }; products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlProduct[] } }>(ctx,
        `query($first: Int!, $after: String, $q: String) { shop { currencyCode } products(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) { pageInfo { hasNextPage endCursor } nodes { ${PRODUCT_FIELDS} } } }`,
        { first: Math.min(o.pageSize, PAGE_PRODUCTS), after: o.cursor, q: filter });
      const items: SourceProduct[] = [];
      for (const p of d.products.nodes ?? []) { const x = await toProduct(ctx, p, d.shop.currencyCode.toUpperCase()); if (x) items.push(x); }
      return { items, next: d.products.pageInfo?.hasNextPage ? d.products.pageInfo.endCursor : null };
    },
    async getProduct(ctx, externalId) {
      if (!GID_PRODUCT.test(externalId)) throw new AppError(400, "SUPPLIER_BAD_ID", "That is not a Shopify product id");
      const d = await gql<{ shop: { currencyCode: string }; product: GqlProduct | null }>(ctx, `query($id: ID!) { shop { currencyCode } product(id: $id) { ${PRODUCT_FIELDS} } }`, { id: externalId });
      const x = d.product ? await toProduct(ctx, d.product, d.shop.currencyCode.toUpperCase()) : null;
      if (!x) throw new AppError(404, "SUPPLIER_NOT_FOUND", "The store no longer has that product");
      return x;
    },
    async getStock(ctx, variants) {
      const out = new Map<string, number | null>();
      const ids = variants.map((v) => v.externalId).filter((id) => GID_VARIANT.test(id));
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        const d = await gql<{ nodes: (GqlVariant | null)[] }>(ctx, "query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id inventoryQuantity inventoryItem { tracked } } } }", { ids: chunk });
        // A variant the store no longer returns is left out of the answer, so the caller keeps its old figure, which then ages out, instead of recording zero.
        for (const n of d.nodes ?? []) if (n?.id) out.set(n.id, stockOf(n));
      }
      return out;
    },
  };
}
