import type { ProductCheck } from "./pricing.js";
import type { WalletSummary } from "./members.js";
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
  /** Products on sale in this category and its subcategories. */
  productCount: number;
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

export interface ProductShelf {
  key: string;
  title: string;
  /** Where "see all" goes: the same filter that produced the items. */
  to: string;
  items: ProductCard[];
}

export interface DiscoveryCard {
  key: string;
  title: string;
  to: string;
  /** `title` is the pictured product, for the image's description; `to` lists everything the tile stands for. */
  tiles: { label: string; to: string; title: string; imageUrl: string }[];
}

/** Everything on the home page below the hero, built only from products on sale. Empty sections are left out. */
export interface StorefrontPayload {
  cards: DiscoveryCard[];
  shelves: ProductShelf[];
  brands: { name: string; products: number }[];
  rateStale: boolean;
}

export interface RelatedPayload {
  related: ProductCard[];
  similar: ProductCard[];
  rateStale: boolean;
}

export interface ProductDetail extends ProductCard {
  brand: string | null;
  model: string | null;
  category: { name: string; slug: string };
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
  /** Set when the price changed since the shopper added the item. */
  previousUnitPrice?: Money;
  lineTotal: Money;
  /** Units on hand for this variant right now (server value). */
  stock: number;
  /**
   * OK and LOW can be bought. INSUFFICIENT (more in the cart than in stock), OUT_OF_STOCK and
   * UNAVAILABLE (product or shop no longer on sale) block checkout until the line is fixed.
   */
  availability: CartAvailability;
  /** Other options of the same product, so the shopper can switch variant without leaving the cart. */
  variants: { id: string; name: string; stock: number }[];
}

export type CartAvailability = "OK" | "LOW" | "INSUFFICIENT" | "OUT_OF_STOCK" | "UNAVAILABLE";

export interface CartPayload {
  groups: { seller: SellerMini; items: CartLine[] }[];
  itemCount: number;
  /** Lines that cannot be bought as they are. Checkout is refused while this is above zero. */
  blockedCount: number;
  subtotal: Money;
  shippingOptions: ShippingOption[];
  /** The voucher asked about, and why it takes nothing off (null when it does). Null when none was asked about. */
  voucher: { id: string; problem: string | null } | null;
  rateStale: boolean;
}

export interface OrderPayload {
  id: string;
  status: string;
  placedAt: string;
  displayCurrency: CurrencyCode;
  frozenRate: string;
  items: {
    productId: string;
    /** Null when the product is no longer sold, so there is no page to open. */
    slug: string | null;
    imageUrl: string | null;
    title: string;
    qty: number;
    unitPrice: Money;
    lineTotal: Money;
  }[];
  subtotal: Money;
  shipping: Money;
  /** The flat service fee on the order. Zero on orders placed before it existed. */
  tax: Money;
  /** What a voucher took off, and its name. Zero and null without one. */
  discount: Money;
  voucher: string | null;
  total: Money;
  /** What is actually charged: always US dollars. */
  charged: Money;
  settlementNote: string;
  payment: { method: PaymentMethod; status: PaymentStatus; amount: Money } | null;
  /** The latest online payment attempt, if one was started. */
  paymentAttempt: {
    id: string;
    provider: import("./payments.js").PaymentProvider;
    status: import("./payments.js").PaymentAttemptStatus;
    instructions: string | null;
    expiresAt: string;
  } | null;
  shipments: { seller: string; status: string }[];
  /** Parcels a supplier has sent for this order. Carrier and tracking only: nothing about who the supplier is. */
  parcels?: { carrier: string | null; trackingNumber: string; trackingUrl: string | null; status: "PENDING" | "IN_TRANSIT" | "DELIVERED" | "EXCEPTION"; estimatedDelivery: string | null }[];
  canCancel: boolean;
}

export type PaymentMethod = "MOMO" | "COD" | "MTN_MOMO" | "TELECEL_CASH" | "FLASH" | "STRIPE" | "PAYPAL" | "PAYSTACK" | "USDT_TRC20" | "ZAZAPAY";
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

/** A US delivery address. `region` is the 2-letter state code; older saved addresses may lack a ZIP code. */
export interface AddressFields {
  name: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string | null;
}

/** A delivery address the customer has used before. */
export interface SavedAddress extends AddressFields {
  id: string;
}

export interface ShippingOption {
  method: ShippingMethod;
  label: string;
  shipping: Money;
  /** The flat service fee, already in `total` and `charged`. */
  tax: Money;
  /** What the chosen voucher takes off, already off `total` and `charged`. */
  discount: Money;
  total: Money;
  /** What is actually charged, in US dollars, for this option. */
  charged: Money;
}

export interface AdminProduct {
  id: string;
  title: string;
  slug: string;
  /** US-dollar amounts as exact decimal strings, e.g. "45.50". */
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
  /** Cost and picture checks for a tracked product; null when nothing is tracked for it. */
  checks: ProductCheck[] | null;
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
  /** US-dollar decimal string for this seller's items. */
  total: string;
  /** Payment method and state for the order. A seller never sees wallet numbers or provider references. */
  payment: { method: PaymentMethod; status: PaymentStatus; verified: boolean } | null;
  items: { title: string; qty: number }[];
  address: AddressFields | null;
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
/** One row of the online payment-attempt feed (provider collections only). */
export interface AdminPaymentAttempt {
  id: string;
  orderId: string;
  customer: string;
  provider: import("./payments.js").PaymentProvider;
  providerLabel: string;
  status: import("./payments.js").PaymentAttemptStatus;
  amount: string;
  phoneMasked: string | null;
  internalReference: string;
  providerReference: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  verifiedAt: string | null;
  failure: { code: string; message: string } | null;
  eventCount: number;
}
export interface AdminPaymentAttemptList { items: AdminPaymentAttempt[]; total: number; page: number; take: number }
export interface AdminPaymentAttemptDetail {
  attempt: AdminPaymentAttempt;
  events: { id: string; status: string; source: string; detail: unknown; at: string }[];
  order: { id: string; status: string; customer: string; total: string; paymentStatus: string | null; paymentMethod: PaymentMethod | null };
}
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
/** One invoice in the admin list. Every payment has exactly one, whatever its method or state. */
export interface AdminInvoice {
  /** Never reused and never changed, for example INV-000042. */
  number: string;
  orderId: string;
  issuedAt: string;
  customer: string;
  method: PaymentMethod;
  methodLabel: string;
  status: PaymentStatus;
  /** US-dollar decimal strings. */
  total: string;
  refunded: string;
  paidAt: string | null;
}
export interface AdminInvoiceList { items: AdminInvoice[]; total: number; page: number; take: number }
/** The printable document. All amounts are US-dollar decimal strings. */
export interface AdminInvoiceDetail extends AdminInvoice {
  /** Who is invoicing: the business name, then any address and tax lines the operator configured. */
  from: string[];
  /** `contact` is the email address, or the mobile number of a customer who has none. */
  billTo: { name: string; contact: string; address: string | null };
  lines: { title: string; shop: string; qty: number; unitPrice: string; lineTotal: string }[];
  subtotal: string;
  shipping: string;
  tax: string;
  /** What a voucher took off, and its name. */
  discount: string;
  voucher: string | null;
  /** What came off the order because a shop cancelled or the customer returned part of it before paying. "0.00" when nothing did. */
  removed: string;
  paid: string;
  balanceDue: string;
  /** provider: confirmed by the payment provider; manual: recorded by staff; none: no money taken. */
  confirmation: "provider" | "manual" | "none";
  provider: string | null;
  providerReference: string | null;
  /** The provider's id for the charge itself (what to search for in Stripe or PayPal), when it is known. */
  transactionId: string | null;
  /** What the customer was charged, when that was not US dollars. A refund goes back in this currency. */
  charge: import("./payments.js").PaymentCharge | null;
  /** The reference staff typed when they recorded a payment by hand. */
  reference: string | null;
  refunds: { amount: string; reference: string; at: string }[];
}
export type UserAccountStatus = "ACTIVE" | "SUSPENDED" | "DISABLED";

export interface AdminUser {
  id: string;
  /** The chosen username, else the email's local part, else the phone number. */
  username: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  isAdmin: boolean;
  adminRole: AdminRole | null;
  status: UserAccountStatus;
  deletedAt: string | null;
  shop: string | null;
  orders: number;
  createdAt: string;
  lastLoginAt: string | null;
  authProvider: "email" | "phone" | "facebook" | "unknown";
}

export interface AdminUserDetail extends AdminUser {
  walletCode: string;
  canDeposit: boolean;
  canWithdraw: boolean;
  wallet: WalletSummary;
  /** Deposit and withdrawal requests waiting for a decision. */
  pendingRequests: number;
  locale: string;
  displayCurrency: string;
  statusReason: string | null;
  statusUpdatedAt: string | null;
  statusUpdatedBy: string | null;
  mustChangePassword: boolean;
  passwordChangedAt: string | null;
  sessionVersion: number;
  hasPassword: boolean;
  hasGoogleAuth: boolean;
  hasFacebookAuth: boolean;
  hasPhoneAuth: boolean;
  emailVerifiedHint: "verified_or_sso" | "phone_only" | "unknown";
  reset: {
    lastRequestedAt: string | null;
    lastRequestedBy: string | null;
    lastDeliveryStatus: string | null;
    lastUsedAt: string | null;
    hasActiveToken: boolean;
    activeTokenExpiresAt: string | null;
  };
  recentSecurityActions: AdminActivityEntry[];
  /** Most recent sign-ins (newest first): when, from where, on what device. For security review only. */
  recentLogins: LoginSummary[];
}

/** One recorded sign-in, for the admin "where did they log in from" view. */
export interface LoginSummary {
  at: string;
  ip: string | null;
  device: string;
  /** Approximate location when known (e.g. "Austin, US"); null until geo enrichment fills it. */
  location: string | null;
}

export interface AdminUserStats {
  total: number;
  active: number;
  suspended: number;
  disabled: number;
  deleted: number;
  admins: number;
  newThisWeek: number;
}
export interface AdminOverview {
  orders: Record<string, number>;
  pendingSellers: number;
  approvedShops: number;
  /** Null for roles without finance:view. US-dollar decimal strings. */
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
  /** US-dollar decimal string. */
  amount: string;
  reference: string;
  createdAt: string;
}

export interface PayoutOwed {
  sellerId: string;
  seller: string;
  /** US-dollar decimal string; negative when returns exceed what is due. */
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

/** Money fields are US-dollar decimal strings. */
export interface Finance {
  commissionPercent: number;
  totals: {
    collected: string; collectedVerified: string; commissionEarned: string; deliveryFees: string; tax: string;
    /** What vouchers took off those sales. Lazaada pays it: the shops are paid as if there were none. */
    vouchers: string;
    sellerShare: string; paidOut: string; outstanding: string; toRefund: string; refunded: string;
  };
  shops: { sellerId: string; seller: string; ownPercent: number | null; outstanding: string; waiting: string; paidOut: string }[];
  /** Delivered and paid for. */
  sales: { shipmentId: string; orderId: string; seller: string; placedAt: string; items: string; commissionPercent: number; commission: string; sellerShare: string; verified: boolean }[];
}

/** What an administrator sees in the reconciliation report. Every item is derived from stored records. */
export const RECONCILIATION_KINDS = [
  "SUCCEEDED_NOT_APPLIED",
  "PAID_WITHOUT_SUCCESS",
  "AMOUNT_MISMATCH",
  "NEEDS_REVIEW",
  "DUPLICATE_SUCCESS",
  "DUPLICATE_REFERENCE",
  "STALE_PENDING",
  "UNPROCESSED_WEBHOOK",
  "ORPHAN_WEBHOOK",
  "LEDGER_MISSING",
  "LEDGER_AMOUNT_MISMATCH",
  "REFUND_MISMATCH",
  "MANUAL_ONLINE_PAID",
] as const;
export type ReconciliationKind = (typeof RECONCILIATION_KINDS)[number];

export interface ReconciliationFinding {
  kind: ReconciliationKind;
  /** high: money may be wrong or at risk. medium: needs a look. low: informational. */
  severity: "high" | "medium" | "low";
  orderId: string | null;
  attemptId: string | null;
  amount: string | null;
  detail: string;
  at: string | null;
}

export interface ReconciliationReport {
  generatedAt: string;
  from: string | null;
  to: string | null;
  counts: Record<ReconciliationKind, number>;
  total: number;
  findings: ReconciliationFinding[];
  /** True when at least one kind hit the per-kind cap, so the real number is higher. */
  truncated: boolean;
}

export interface PaymentsSummary {
  from: string | null;
  to: string | null;
  /** Money a provider confirmed. Manually recorded payments are NOT in this figure. */
  verifiedCollected: string;
  /** Orders an admin marked paid by hand (cash and mobile money on delivery, or a manual override). */
  manuallyRecorded: string;
  /** Online attempts still waiting on the customer or the provider. */
  initiatedPending: { count: number; amount: string };
  refunded: string;
  payments: { pending: number; paid: number; refunded: number; void: number };
  byProvider: { provider: import("./payments.js").PaymentProvider; label: string; attempts: number; succeeded: number; failed: number; expired: number; pending: number; collected: string }[];
  /** Number of open reconciliation findings in the same window. */
  discrepancies: number;
}

/** A printable record of one order. Only its owner can read it. Wallet numbers are masked. */
export interface ReceiptPayload {
  orderId: string;
  /** Short reference a customer can quote to support. */
  number: string;
  placedAt: string;
  status: string;
  deliverTo: AddressFields | null;
  lines: { shop: string; title: string; qty: number; unitPrice: Money; lineTotal: Money }[];
  subtotal: Money;
  shipping: Money;
  /** The flat service fee on the order. Zero on orders placed before it existed. */
  tax: Money;
  discount: Money;
  voucher: string | null;
  total: Money;
  charged: Money;
  settlementNote: string;
  payment: {
    method: PaymentMethod;
    methodLabel: string;
    status: PaymentStatus;
    /** provider: a payment provider confirmed the money. manual: someone recorded it by hand. none: nothing paid yet. */
    confirmation: "provider" | "manual" | "none";
    amount: Money;
    paidAt: string | null;
    /** The provider's reference when it confirmed the payment. */
    reference: string | null;
    /** The wallet that paid, masked. */
    wallet: string | null;
  };
}
