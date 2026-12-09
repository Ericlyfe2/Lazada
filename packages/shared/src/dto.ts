import type { Money } from "./money.js";
import type { CurrencyCode } from "./currency.js";
import type { AdminRole } from "./permissions.js";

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
  payment: { method: PaymentMethod; status: PaymentStatus; amount: Money } | null;
  shipments: { seller: string; status: string }[];
  canCancel: boolean;
}

export type PaymentMethod = "MOMO" | "COD";
export type PaymentStatus = "PENDING" | "PAID" | "REFUNDED" | "VOID";
export type SellerStatus = "PENDING" | "APPROVED" | "SUSPENDED" | "REJECTED";

export interface MePayload {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  displayCurrency: CurrencyCode;
  isAdmin: boolean;
  /** Which staff role the account holds; null for customers and sellers. */
  adminRole: AdminRole | null;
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
  /** Total across variants. */
  stock: number;
}
export interface AdminCategory { id: string; name: string; slug: string; sort: number; productCount: number }
export interface AdminSeller { id: string; name: string; slug: string; city: string; isMall: boolean; rating: number; productCount: number; status: SellerStatus; ownerEmail: string | null; statusReason: string | null; contactName: string | null; phone: string | null; description: string | null; category: string | null; address: string | null; returnPolicy: string | null; createdAt: string }
export interface AdminFxRate { id: string; quote: CurrencyCode; rate: string; source: string; fetchedAt: string }

export interface Shop { id: string; name: string; slug: string; city: string; status: SellerStatus; statusReason: string | null }
export interface ShipmentView {
  id: string;
  orderId: string;
  status: string;
  placedAt: string;
  /** GHS decimal string for this seller's items. */
  total: string;
  items: { title: string; qty: number }[];
  address: { name: string; phone: string; line1: string; city: string; region: string } | null;
}
export interface AdminOrder {
  id: string;
  email: string;
  status: string;
  placedAt: string;
  total: string;
  refundDue: string;
  refunded: string;
  payment: { method: PaymentMethod; status: PaymentStatus; amount: string; reference: string | null; verified: boolean } | null;
  shipments: { id: string; seller: string; status: string }[];
}
export interface AdminActivityEntry { id: string; admin: string; role: string | null; action: string; changes: unknown; before: unknown; status: number | null; at: string }
export interface AdminSellerDetail {
  shop: AdminSeller;
  /** Count of the shop's products by status. */
  products: Record<string, number>;
  orders: number;
  /** Null without permission to see it. */
  commissionPercent: number | null;
  money: { owed: string; waiting: string } | null;
  history: AdminActivityEntry[] | null;
}
/** One row of the payment operations table. `verified` is true only for provider confirmation. */
export interface AdminPayment {
  orderId: string;
  customer: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amount: string;
  reference: string | null;
  verified: boolean;
  paidAt: string | null;
  updatedAt: string;
  orderStatus: string;
  orderTotal: string;
  sellerCount: number;
}
export interface AdminPaymentList { items: AdminPayment[]; total: number; page: number; take: number }
export interface AdminPaymentEvent {
  id: string;
  status: PaymentStatus;
  source: "MANUAL" | "PROVIDER";
  amount: string;
  reference: string | null;
  recordedBy: string | null;
  at: string;
}
export interface AdminPaymentDetail { payment: AdminPayment; events: AdminPaymentEvent[] }
export interface AdminUser { id: string; email: string; isAdmin: boolean; adminRole: AdminRole | null; shop: string | null; orders: number; createdAt: string }
export interface AdminOverview {
  orders: Record<string, number>;
  pendingSellers: number;
  approvedShops: number;
  /** Null for roles without finance:view. GHS decimal strings. */
  money: { collected: string; verified: string; sales: string; commission: string; owedToShops: string; toRefund: string; refunded: string } | null;
  /** Latest admin changes. Null for roles without activity:view. */
  activity: AdminActivityEntry[] | null;
  lowStock: number;
  users: number;
  products: number;
}

export interface PayoutView {
  id: string;
  seller: string;
  /** GHS decimal string. */
  amount: string;
  reference: string;
  createdAt: string;
}

export interface PayoutOwed {
  sellerId: string;
  seller: string;
  /** GHS decimal string; negative when returns exceed what is due. */
  owed: string;
  waiting: string;
}

export interface Earnings {
  commissionPercent: number;
  due: string;
  waiting: string;
  deductions: string;
  owed: string;
  paid: string;
  payouts: PayoutView[];
}

/** Money fields are GHS decimal strings. */
export interface Finance {
  commissionPercent: number;
  totals: {
    collected: string; collectedVerified: string; commissionEarned: string; deliveryFees: string;
    sellerShare: string; paidOut: string; outstanding: string; toRefund: string; refunded: string;
  };
  shops: { sellerId: string; seller: string; ownPercent: number | null; outstanding: string; waiting: string; paidOut: string }[];
  /** Delivered and paid for. */
  sales: { shipmentId: string; orderId: string; seller: string; placedAt: string; items: string; commissionPercent: number; commission: string; sellerShare: string; verified: boolean }[];
}
