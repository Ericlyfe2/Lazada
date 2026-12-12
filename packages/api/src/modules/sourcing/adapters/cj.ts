import { stateName } from "@lazaada/shared";
import { AppError } from "../../../lib/errors.js";
import { decimalToMinor } from "../money.js";
import { safeFetch } from "../ssrf.js";
import { NO_CAPABILITIES, type AdapterContext, type ListOptions, type ListPage, type PlaceOrderInput, type PlacedOrder, type ShippingQuote, type SourceProduct, type SupplierAdapter, type TrackingInfo } from "../types.js";

/**
 * CJdropshipping Open API 2.0, from the official documentation (developers.cjdropshipping.com, read 2026-12-09):
 *   POST /authentication/getAccessToken { apiKey }  ->  accessToken (header `CJ-Access-Token`, valid 180 days)
 *   GET  /product/listV2, /product/query?pid=, /product/variant/query?pid=, /product/stock/queryBySku?sku=
 *   POST /logistic/freightCalculate, POST /shopping/order/createOrderV2, GET /shopping/order/getOrderDetail?orderId=
 * Limits: 1 call per second (QPS = 1), list page size at most 100. All prices are US dollars.
 * Orders are created with payType 3 ("create order only"): nothing is paid from the CJ balance automatically; a
 * person pays the order in CJ. THIS ADAPTER HAS NOT BEEN RUN AGAINST A LIVE CJ ACCOUNT: no API key was available.
 */
const BASE = "https://developers.cjdropshipping.com/api2.0/v1";
const MIN_GAP_MS = 1100;
let lastCall = 0;
const tokens = new Map<string, { token: string; expires: number }>();

async function pace(now: () => number): Promise<void> {
  const wait = lastCall + MIN_GAP_MS - now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = now();
}

interface CjEnvelope<T> { code?: number; result?: boolean; message?: string; data?: T }

async function call<T>(ctx: AdapterContext, method: "GET" | "POST", path: string, body?: unknown, auth = true): Promise<T> {
  if (!ctx.fetchImpl) await pace(Date.now);
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (auth) headers["CJ-Access-Token"] = await accessToken(ctx);
  const res = await safeFetch(`${BASE}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), fetchImpl: ctx.fetchImpl, resolve: ctx.resolve });
  let env: CjEnvelope<T>;
  try {
    env = JSON.parse(res.body.toString("utf8")) as CjEnvelope<T>;
  } catch {
    throw new AppError(502, "SUPPLIER_BAD_RESPONSE", "CJdropshipping did not return JSON");
  }
  if (res.status === 429 || env.code === 1600200) throw new AppError(429, "SUPPLIER_RATE_LIMITED", "CJdropshipping is rate limiting requests");
  if (res.status === 401 || env.code === 1600001 || env.code === 1600002 || env.code === 1601000) throw new AppError(502, "SUPPLIER_AUTH", "CJdropshipping refused the API credentials");
  if (!env.result || (env.code !== undefined && env.code !== 200)) throw new AppError(502, "SUPPLIER_ERROR", `CJdropshipping error ${env.code ?? res.status}: ${String(env.message ?? "").slice(0, 120)}`);
  return env.data as T;
}

async function accessToken(ctx: AdapterContext): Promise<string> {
  const apiKey = ctx.credentials["apiKey"];
  if (!apiKey) throw new AppError(400, "CREDENTIALS_MISSING", "The CJdropshipping API key is required");
  const cached = tokens.get(ctx.supplier.id);
  if (cached && cached.expires > ctx.now.getTime() + 60_000) return cached.token;
  const data = await call<{ accessToken?: string; accessTokenExpiryDate?: string }>(ctx, "POST", "/authentication/getAccessToken", { apiKey }, false);
  if (!data?.accessToken) throw new AppError(502, "SUPPLIER_AUTH", "CJdropshipping did not return an access token");
  const expiry = data.accessTokenExpiryDate ? Date.parse(data.accessTokenExpiryDate) : NaN;
  tokens.set(ctx.supplier.id, { token: data.accessToken, expires: Number.isFinite(expiry) ? expiry : ctx.now.getTime() + 24 * 3_600_000 });
  return data.accessToken;
}

export function forgetCjToken(supplierId: string): void {
  tokens.delete(supplierId);
}

/** CJ prices can be a range ("1.20 -- 3.50"); the upper bound is used so cost is never understated. */
function upperPrice(v: unknown): bigint | null {
  const parts = String(v ?? "").split(/\s*--\s*|\s*-\s*/).map((x) => decimalToMinor(x.trim())).filter((x): x is bigint => x !== null);
  return parts.length ? parts.reduce((a, b) => (b > a ? b : a)) : null;
}

interface CjListItem { id?: string; nameEn?: string; sku?: string; bigImage?: string; sellPrice?: string | number; nowPrice?: string | number; threeCategoryName?: string; twoCategoryName?: string; oneCategoryName?: string; warehouseInventoryNum?: number; deliveryCycle?: string; description?: string }
interface CjVariant { vid?: string; variantNameEn?: string; variantSku?: string; barcode?: string; variantKey?: string; variantWeight?: number; variantSellPrice?: number | string; variantImage?: string }

export function createCjAdapter(): SupplierAdapter {
  return {
    capabilities: { ...NO_CAPABILITIES, healthCheck: true, listProducts: true, search: true, stock: true, shippingQuote: true, placeOrder: true, orderStatus: true, tracking: true },
    async healthCheck(ctx) {
      await call(ctx, "GET", "/product/listV2?page=1&size=1");
      return { ok: true, detail: "CJdropshipping accepted the API key and answered a product query." };
    },
    async listProducts(ctx, o: ListOptions): Promise<ListPage> {
      const page = o.cursor ? Number(o.cursor) : 1;
      const q = new URLSearchParams({ page: String(page), size: String(Math.min(o.pageSize, 100)), features: "enable_description" });
      if (o.keyword) q.set("keyWord", o.keyword);
      if (o.categoryId) q.set("categoryId", o.categoryId);
      if (o.countryCode) q.set("countryCode", o.countryCode);
      const data = await call<{ totalRecords?: number; totalPages?: number; content?: { productList?: CjListItem[] }[] }>(ctx, "GET", `/product/listV2?${q.toString()}`);
      const items: SourceProduct[] = [];
      for (const group of data?.content ?? []) {
        for (const p of group.productList ?? []) {
          if (!p.id) continue;
          const cost = upperPrice(p.nowPrice ?? p.sellPrice);
          const days = /^(\d+)-(\d+)$/.exec(p.deliveryCycle ?? "");
          items.push({
            externalId: p.id, externalSku: p.sku, title: p.nameEn ?? "", description: p.description ?? "", currency: "USD",
            categoryPath: [p.oneCategoryName, p.twoCategoryName, p.threeCategoryName].filter(Boolean).join(" > "), images: p.bigImage ? [p.bigImage] : [], attributes: {},
            // The list gives one summary price and a stock figure; real variants are fetched by getProduct() at import time.
            variants: cost ? [{ externalId: `${p.id}:summary`, sku: p.sku, name: "Summary", attributes: {}, costMinor: cost, stock: typeof p.warehouseInventoryNum === "number" ? p.warehouseInventoryNum : null }] : [],
            shipDaysMin: days ? Number(days[1]) : undefined, shipDaysMax: days ? Number(days[2]) : undefined,
          });
        }
      }
      const pages = Math.min(data?.totalPages ?? 1, 1000);
      return { items, next: page < pages ? String(page + 1) : null, total: data?.totalRecords };
    },
    async getProduct(ctx, externalId) {
      const p = await call<{ pid?: string; productNameEn?: string; productSku?: string; bigImage?: string; productImageSet?: string[]; description?: string; categoryName?: string; sellPrice?: string }>(ctx, "GET", `/product/query?pid=${encodeURIComponent(externalId)}`);
      const vs = await call<CjVariant[]>(ctx, "GET", `/product/variant/query?pid=${encodeURIComponent(externalId)}`);
      return {
        externalId, externalSku: p?.productSku, title: p?.productNameEn ?? "", description: p?.description ?? "", currency: "USD", categoryPath: p?.categoryName,
        images: p?.productImageSet?.length ? p.productImageSet : p?.bigImage ? [p.bigImage] : [], attributes: {},
        variants: (vs ?? []).flatMap((v) => {
          const cost = upperPrice(v.variantSellPrice);
          if (!v.vid || !cost) return [];
          const attrs = v.variantKey ? Object.fromEntries(v.variantKey.split("-").map((x, i) => [`Option ${i + 1}`, x])) : {};
          return [{ externalId: v.vid, sku: v.variantSku, barcode: v.barcode, name: v.variantNameEn ?? v.variantKey ?? "Default", attributes: attrs, costMinor: cost, stock: null, weightGrams: typeof v.variantWeight === "number" ? Math.round(v.variantWeight) : undefined, imageUrl: v.variantImage }];
        }),
      } satisfies SourceProduct;
    },
    async getStock(ctx, variants) {
      const out = new Map<string, number | null>();
      for (const v of variants) {
        const sku = v.sku;
        if (!sku) { out.set(v.externalId, null); continue; }
        const rows = await call<{ totalInventoryNum?: number }[]>(ctx, "GET", `/product/stock/queryBySku?sku=${encodeURIComponent(sku)}`);
        out.set(v.externalId, Array.isArray(rows) ? rows.reduce((a, r) => a + (typeof r.totalInventoryNum === "number" ? r.totalInventoryNum : 0), 0) : null);
      }
      return out;
    },
    async quoteShipping(ctx, variantExternalId, qty, destCountry): Promise<ShippingQuote | null> {
      const from = String(ctx.supplier.settings["fromCountry"] ?? "CN");
      const rows = await call<{ logisticAging?: string; logisticPrice?: number; logisticName?: string }[]>(ctx, "POST", "/logistic/freightCalculate", {
        startCountryCode: from, endCountryCode: destCountry, products: [{ quantity: qty, vid: variantExternalId }],
      });
      const best = (rows ?? []).filter((r) => typeof r.logisticPrice === "number").sort((a, b) => (a.logisticPrice ?? 0) - (b.logisticPrice ?? 0))[0];
      if (!best || best.logisticPrice === undefined) return null;
      const m = /^(\d+)-(\d+)$/.exec(best.logisticAging ?? "");
      const amount = decimalToMinor(best.logisticPrice);
      if (amount === null) return null;
      return { amount, currency: "USD", daysMin: m ? Number(m[1]) : null, daysMax: m ? Number(m[2]) : null, carrier: best.logisticName };
    },
    async placeOrder(ctx, input: PlaceOrderInput): Promise<PlacedOrder> {
      const first = input.lines[0];
      if (!first) throw new AppError(400, "NO_LINES", "Nothing to order");
      const quote = await this.quoteShipping?.(ctx, first.variantExternalId, first.qty, "US");
      if (!quote?.carrier) throw new AppError(422, "NO_SHIPPING_TO_US", "CJdropshipping returned no shipping method to the United States for this item");
      const data = await call<{ orderId?: string; orderStatus?: string }>(ctx, "POST", "/shopping/order/createOrderV2", {
        orderNumber: input.orderRef, shippingCountryCode: "US", shippingCountry: "United States", shippingProvince: stateName(input.ship.region), shippingCity: input.ship.city, shippingZip: input.ship.postalCode ?? "",
        shippingCustomerName: input.ship.name, shippingAddress: [input.ship.line1, input.ship.line2].filter(Boolean).join(", "), shippingPhone: input.ship.phone, logisticName: quote.carrier,
        fromCountryCode: String(ctx.supplier.settings["fromCountry"] ?? "CN"), payType: 3, products: input.lines.map((l) => ({ vid: l.variantExternalId, quantity: l.qty })),
      });
      if (!data?.orderId) throw new AppError(502, "SUPPLIER_BAD_RESPONSE", "CJdropshipping did not return an order id");
      return { externalOrderId: String(data.orderId), status: "SUBMITTED", detail: "Created in CJdropshipping, awaiting payment there." };
    },
    async getOrder(ctx, externalOrderId): Promise<TrackingInfo> {
      const d = await call<{ orderStatus?: string; trackNumber?: string | null; trackingProvider?: string | null }>(ctx, "GET", `/shopping/order/getOrderDetail?orderId=${encodeURIComponent(externalOrderId)}`);
      const s = (d?.orderStatus ?? "").toUpperCase();
      const status: TrackingInfo["status"] = s.includes("DELIVER") ? "DELIVERED" : s.includes("CANCEL") ? "CANCELLED" : d?.trackNumber ? "SHIPPED" : s === "CREATED" ? "SUBMITTED" : "CONFIRMED";
      return { status, trackingNumber: d?.trackNumber ?? undefined, carrier: d?.trackingProvider ?? undefined };
    },
  };
}
