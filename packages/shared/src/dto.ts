import type { Money } from "./money.js";
import type { CurrencyCode } from "./currency.js";

export interface SellerMini {
  id: string;
  name: string;
  slug: string;
  city: string;
  isMall: boolean;
}

export interface ProductCard {
  id: string;
  slug: string;
  title: string;
  imageUrl: string | null;
  price: Money;
  compareAt: Money | null;
  discountPct: number | null;
  freeShipping: boolean;
  coinEligible: boolean;
  coinSavings: Money | null;
  seller: SellerMini;
  rating: number;
  soldCount: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  rateStale: boolean;
}

export interface CategoryNode {
  id: string;
  name: string;
  slug: string;
  iconUrl: string | null;
  children: CategoryNode[];
}

export interface VariantDto {
  id: string;
  name: string;
  sku: string;
  price: Money;
  stock: number;
}

export interface ReviewDto {
  id: string;
  rating: number;
  body: string;
  createdAt: string;
  author: string;
}

export interface ProductDetail extends ProductCard {
  description: string;
  images: string[];
  variants: VariantDto[];
  specs: { label: string; value: string }[];
  reviewSummary: { average: number; count: number; latest: ReviewDto[] };
  rateStale: boolean;
}

export interface HomePayload {
  serverNow: string;
  trending: string[];
  categories: CategoryNode[];
  promos: { products: ProductCard[]; voucher: Money };
  flashSale: { endsAt: string; items: ProductCard[] };
  feed: Page<ProductCard>;
  rateStale: boolean;
}

export interface MallPayload {
  brands: SellerMini[];
  banners: ProductCard[];
  trustBar: string[];
  trends: { title: string; hashtags: string[]; items: ProductCard[] }[];
  tabs: { key: string; label: string; categorySlug: string | null }[];
  rateStale: boolean;
}

export interface CartLine {
  id: string;
  productId: string;
  variantId: string;
  title: string;
  variantName: string;
  imageUrl: string | null;
  qty: number;
  unitPrice: Money;
  lineTotal: Money;
}

export interface CartPayload {
  groups: { seller: SellerMini; items: CartLine[] }[];
  itemCount: number;
  subtotal: Money;
  shippingOptions: ShippingOption[];
  rateStale: boolean;
}

export interface OrderPayload {
  id: string;
  status: string;
  placedAt: string;
  displayCurrency: CurrencyCode;
  frozenRate: string;
  items: { title: string; qty: number; unitPrice: Money; lineTotal: Money }[];
  subtotal: Money;
  shipping: Money;
  total: Money;
  /** What is actually charged: always GHS in v1. */
  chargedGhs: Money;
  settlementNote: string;
}

export interface MePayload {
  id: string;
  email: string;
  displayCurrency: CurrencyCode;
  isAdmin: boolean;
}

export type ShippingMethod = "standard" | "express";

export interface ShippingOption {
  method: ShippingMethod;
  label: string;
  shipping: Money;
  total: Money;
  /** What is actually charged, in GHS, for this option. */
  chargedGhs: Money;
}

export interface AdminProduct {
  id: string;
  title: string;
  slug: string;
  /** GHS amounts as exact decimal strings, e.g. "45.50". */
  price: string;
  compareAt: string | null;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  freeShipping: boolean;
  coinEligible: boolean;
  soldCount: number;
  categoryId: string;
  sellerId: string;
}
export interface AdminCategory { id: string; name: string; slug: string; sort: number; productCount: number }
export interface AdminSeller { id: string; name: string; slug: string; city: string; isMall: boolean; rating: number; productCount: number }
export interface AdminFxRate { id: string; quote: CurrencyCode; rate: string; source: string; fetchedAt: string }
