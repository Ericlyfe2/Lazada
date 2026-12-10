import type { SupplierIntegration } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { createCjAdapter } from "./adapters/cj.js";
import { createDawuroboAdapter } from "./adapters/dawurobo.js";
import { createFeedAdapter } from "./adapters/feed.js";
import { createShopifyAdapter } from "./adapters/shopify.js";
import { createWooAdapter } from "./adapters/woocommerce.js";
import { NO_CAPABILITIES, type IntegrationInfo, type SupplierAdapter } from "./types.js";

/**
 * The capability registry. A capability is only listed as true when the adapter code for it exists AND the supplier's
 * own documentation says the API supports it. "IMPLEMENTED" means the code is written and tested against simulated
 * responses; it does NOT mean it has been run against a live account. `note` says exactly what is unverified.
 */
const manual: SupplierAdapter = {
  capabilities: { ...NO_CAPABILITIES },
  async healthCheck() {
    return { ok: true, detail: "Manual supplier: nothing to connect. Products are added by admins and orders are placed by hand." };
  },
};

const adapters: Partial<Record<SupplierIntegration, () => SupplierAdapter>> = {
  CSV_FEED: () => createFeedAdapter("csv"),
  JSON_FEED: () => createFeedAdapter("json"),
  XML_FEED: () => createFeedAdapter("xml"),
  WOOCOMMERCE: () => createWooAdapter(),
  SHOPIFY: () => createShopifyAdapter(),
  CJ_DROPSHIPPING: () => createCjAdapter(),
  DAWUROBO: () => createDawuroboAdapter(),
  MANUAL: () => manual,
};

const testOverrides = new Map<SupplierIntegration, SupplierAdapter>();
/** Test hook only: lets a test stand in for a vendor API. Ignored outside the test environment. */
export function setAdapterForTests(kind: SupplierIntegration, adapter: SupplierAdapter | null): void {
  if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) return;
  if (adapter) testOverrides.set(kind, adapter); else testOverrides.delete(kind);
}

export function getAdapter(kind: SupplierIntegration): SupplierAdapter {
  const over = testOverrides.get(kind);
  if (over) return over;
  const make = adapters[kind];
  if (!make) throw new AppError(501, "INTEGRATION_NOT_AVAILABLE", `The ${kind} integration is awaiting verification and cannot be used yet`);
  return make();
}

const cache = new Map<SupplierIntegration, SupplierAdapter>();
const info = (kind: SupplierIntegration): SupplierAdapter | null => {
  const make = adapters[kind];
  if (!make) return null;
  let a = cache.get(kind);
  if (!a) { a = make(); cache.set(kind, a); }
  return a;
};

const META: Record<SupplierIntegration, Omit<IntegrationInfo, "integration" | "capabilities">> = {
  CSV_FEED: { label: "CSV feed", status: "IMPLEMENTED", credentialFields: ["bearerToken"], docsUrl: null, note: "Lazaada's documented CSV format, fetched from a public https URL or uploaded by an admin. Optional bearer token. Tested with simulated feeds." },
  JSON_FEED: { label: "JSON feed", status: "IMPLEMENTED", credentialFields: ["bearerToken"], docsUrl: null, note: "Lazaada's documented JSON format, fetched from a public https URL or uploaded by an admin. Tested with simulated feeds." },
  XML_FEED: { label: "XML feed", status: "IMPLEMENTED", credentialFields: ["bearerToken"], docsUrl: null, note: "Lazaada's documented XML format, fetched from a public https URL or uploaded by an admin. DOCTYPE and ENTITY declarations are refused. Tested with simulated feeds." },
  WOOCOMMERCE: { label: "WooCommerce store", status: "IMPLEMENTED", credentialFields: ["consumerKey", "consumerSecret"], docsUrl: "https://woocommerce.github.io/woocommerce-rest-api-docs/", note: "REST API v3, read-only (catalogue and stock). No order placement: WooCommerce has no dropshipping order contract. Tested with simulated responses; not run against a live store." },
  CJ_DROPSHIPPING: { label: "CJdropshipping", status: "IMPLEMENTED", credentialFields: ["apiKey"], docsUrl: "https://developers.cjdropshipping.com/", note: "Official Open API 2.0 (catalogue, stock, freight to Ghana, order creation, tracking). Needs an API key from the CJ account. Tested with simulated responses; NOT yet run against a live CJ account." },
  SHOPIFY: { label: "Shopify store", status: "IMPLEMENTED", credentialFields: ["accessToken"], docsUrl: "https://shopify.dev/docs/api/admin-graphql", note: "GraphQL Admin API, read-only (catalogue and stock); the deprecated REST product API is not used. Needs the store address (name.myshopify.com) and an access token from an app the store owner installed with read_products and read_inventory. Prices are read in the store's own currency. No order placement: a Shopify store has no supplier-order contract. Tested with simulated responses; NOT yet run against a live store." },
  DAWUROBO: { label: "Dawurobo", status: "IMPLEMENTED", credentialFields: ["apiKey", "signingSecret"], docsUrl: "https://docs.dawurobo.com/docs/safe-catalog", note: "Syndicated catalogue API, read-only (products and in-stock status). Needs an API key and signing secret from Dawurobo's Partner Hub. Dawurobo only says whether an item is in stock, so set how many units to offer for in-stock items, or everything shows as sold out. No order placement: orders are placed by hand. Tested with simulated responses; NOT yet run against a live Dawurobo key." },
  MANUAL: { label: "Manual supplier", status: "IMPLEMENTED", credentialFields: [], docsUrl: null, note: "No API. Admins add products and place supplier orders by hand." },
};

export function listIntegrations(): IntegrationInfo[] {
  return (Object.keys(META) as SupplierIntegration[]).map((k) => ({ integration: k, ...META[k], capabilities: info(k)?.capabilities ?? { ...NO_CAPABILITIES } }));
}

export function integrationInfo(kind: SupplierIntegration): IntegrationInfo {
  return { integration: kind, ...META[kind], capabilities: info(kind)?.capabilities ?? { ...NO_CAPABILITIES } };
}
