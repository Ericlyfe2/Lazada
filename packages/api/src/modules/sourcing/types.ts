import type { SupplierIntegration } from "@prisma/client";

/** What an adapter returns: one supplier listing in a neutral shape, before any Lazaada rule is applied. */
export interface SourceVariant {
  externalId: string;
  sku?: string | undefined;
  barcode?: string | undefined;
  name: string;
  attributes: Record<string, string>;
  /** Supplier price in 1/100 of `currency`. */
  costMinor: bigint;
  /** null = the supplier did not report stock (unknown, never zero). */
  stock: number | null;
  weightGrams?: number | undefined;
  imageUrl?: string | undefined;
}

export interface SourceProduct {
  externalId: string;
  externalSku?: string | undefined;
  title: string;
  description: string;
  brand?: string | undefined;
  barcode?: string | undefined;
  categoryPath?: string | undefined;
  sourceUrl?: string | undefined;
  currency: string;
  images: string[];
  attributes: Record<string, string>;
  variants: SourceVariant[];
  originCountry?: string | undefined;
  shipDaysMin?: number | undefined;
  shipDaysMax?: number | undefined;
  /** The supplier's own last-modified time, when it gives one (used for incremental runs). */
  updatedAt?: string | undefined;
}

export interface Capabilities {
  healthCheck: boolean;
  listProducts: boolean;
  search: boolean;
  stock: boolean;
  shippingQuote: boolean;
  placeOrder: boolean;
  orderStatus: boolean;
  tracking: boolean;
  webhooks: boolean;
  incrementalSync: boolean;
}

export const NO_CAPABILITIES: Capabilities = {
  healthCheck: false, listProducts: false, search: false, stock: false, shippingQuote: false,
  placeOrder: false, orderStatus: false, tracking: false, webhooks: false, incrementalSync: false,
};

export interface ShippingQuote {
  /** Quote in US cents per unit, converted by the caller if the supplier quotes in another currency. */
  amount: bigint;
  currency: string;
  daysMin: number | null;
  daysMax: number | null;
  carrier?: string | undefined;
}

export interface AdapterSupplier {
  id: string;
  name: string;
  endpointUrl: string | null;
  settings: Record<string, unknown>;
  destinations: string[];
}

export interface AdapterContext {
  supplier: AdapterSupplier;
  credentials: Record<string, string>;
  fetchImpl?: typeof fetch | undefined;
  /** Test hook: replaces DNS for the SSRF guard. */
  resolve?: ((host: string) => Promise<string[]>) | undefined;
  /** The file an admin uploaded for a feed supplier, if any (read lazily, only feed adapters call it). */
  loadUpload?: (() => Promise<{ format: "csv" | "json" | "xml"; text: string } | null>) | undefined;
  now: Date;
}

export interface ListOptions {
  cursor: string | null;
  pageSize: number;
  keyword?: string | undefined;
  categoryId?: string | undefined;
  countryCode?: string | undefined;
  /** Only products changed since this time, where the supplier supports it. */
  modifiedSince?: Date | undefined;
}

export interface ListPage {
  items: SourceProduct[];
  next: string | null;
  total?: number | undefined;
  /** True when the supplier cannot show its whole catalogue, so a missing product proves nothing. */
  partial?: boolean | undefined;
}

export interface PlaceOrderInput {
  orderRef: string;
  lines: { variantExternalId: string; sku?: string | undefined; qty: number }[];
  ship: { name: string; phone: string; line1: string; line2?: string | null; city: string; region: string; postalCode?: string | null; country: string };
}

export interface PlacedOrder {
  externalOrderId: string;
  status: "SUBMITTED" | "CONFIRMED" | "REJECTED";
  detail?: string | undefined;
}

export interface TrackingInfo {
  status: "SUBMITTED" | "CONFIRMED" | "SHIPPED" | "DELIVERED" | "CANCELLED" | "REJECTED";
  trackingNumber?: string | undefined;
  carrier?: string | undefined;
  trackingUrl?: string | undefined;
}

export interface SupplierAdapter {
  readonly capabilities: Capabilities;
  healthCheck(ctx: AdapterContext): Promise<{ ok: boolean; detail: string }>;
  listProducts?(ctx: AdapterContext, opts: ListOptions): Promise<ListPage>;
  /** Full detail (variants) for one product, for suppliers whose list call returns only a summary. */
  getProduct?(ctx: AdapterContext, externalId: string): Promise<SourceProduct>;
  getStock?(ctx: AdapterContext, variants: { externalId: string; sku?: string | undefined; productExternalId: string }[]): Promise<Map<string, number | null>>;
  quoteShipping?(ctx: AdapterContext, variantExternalId: string, qty: number, destCountry: string): Promise<ShippingQuote | null>;
  placeOrder?(ctx: AdapterContext, input: PlaceOrderInput): Promise<PlacedOrder>;
  getOrder?(ctx: AdapterContext, externalOrderId: string): Promise<TrackingInfo>;
}

export type IntegrationStatus = "IMPLEMENTED" | "AWAITING_VERIFICATION";

export interface IntegrationInfo {
  integration: SupplierIntegration;
  label: string;
  status: IntegrationStatus;
  /** Credential field names the admin must supply. */
  credentialFields: string[];
  docsUrl: string | null;
  /** What has and has not been verified, in plain words. */
  note: string;
  capabilities: Capabilities;
}
