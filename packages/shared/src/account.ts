/** What the Account page and the lists behind it exchange with the API. Every one of them belongs to the signed-in customer. */
import type { Money } from "./money.js";
import type { ProductCard, SellerStatus } from "./dto.js";
import type { WalletTx } from "./members.js";
import type { SupportStatus } from "./support.js";

/**
 * The order lists a customer can open. An order waiting for an online payment is TO PAY, not PROCESSING, although the shop
 * already holds the stock for it.
 */
export const ORDER_VIEWS = ["all", "to_pay", "processing", "shipped", "delivered", "cancelled"] as const;
export type OrderView = (typeof ORDER_VIEWS)[number];

export const RETURN_REASONS = ["DAMAGED", "WRONG_ITEM", "NOT_AS_DESCRIBED", "MISSING_PARTS", "CHANGED_MIND", "OTHER"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
export const RETURN_REASON_LABELS: Record<ReturnReason, string> = {
  DAMAGED: "It arrived damaged",
  WRONG_ITEM: "I got the wrong item",
  NOT_AS_DESCRIBED: "It is not as described",
  MISSING_PARTS: "Something is missing",
  CHANGED_MIND: "I changed my mind",
  OTHER: "Something else",
};

export interface AccountSummary {
  orders: {
    toPay: number;
    processing: number;
    shipped: number;
    /** Delivered products still waiting for a review. */
    toReview: number;
    /** Return requests that are still open. */
    returns: number;
  };
  /** Pesewas, like everything in the wallet. Promo credit is separate from the balance. */
  wallet: { balanceMinor: number; promoMinor: number };
  /** ready: claimed and not used yet. open: can still be claimed. */
  vouchers: { ready: number; open: number };
  /** The shop this customer owns, if they applied for one. */
  shop: { name: string; status: SellerStatus } | null;
}

/** Promo credit staff have recorded for this customer, and what it was for. */
export interface RewardsPayload { promoMinor: number; items: WalletTx[] }

/** UNAVAILABLE: no longer sold. OUT_OF_STOCK: sold, but none left right now. */
export type WishlistAvailability = "OK" | "OUT_OF_STOCK" | "UNAVAILABLE";
export type WishlistItemDto = ProductCard & { availability: WishlistAvailability };
export interface WishlistPayload { items: WishlistItemDto[]; rateStale: boolean }

export interface PendingReview {
  productId: string;
  slug: string;
  title: string;
  imageUrl: string | null;
  orderId: string;
  orderedAt: string;
}
export interface WrittenReview {
  id: string;
  productId: string;
  /** Null when the product is no longer sold. */
  slug: string | null;
  title: string;
  imageUrl: string | null;
  rating: number;
  body: string;
  createdAt: string;
}
export interface MyReviewsPayload { pending: PendingReview[]; written: WrittenReview[] }

/** The largest photo search by image takes. The browser makes photos smaller before it sends them. */
export const IMAGE_SEARCH_MAX_BYTES = 4 * 1024 * 1024;
export const IMAGE_SEARCH_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export interface ImageSearchPayload {
  /** Products on sale whose own photo looks like the one sent, the closest first. */
  items: ProductCard[];
  /** How many product photos it was compared with. */
  compared: number;
  rateStale: boolean;
}

export interface MyReturnsPayload {
  /** Orders with something delivered and no request open yet. */
  eligible: { orderId: string; placedAt: string; items: { title: string; imageUrl: string | null }[] }[];
  /** Requests are support conversations, so the reply arrives where the customer already reads messages. */
  requests: { conversationId: string; reference: string; orderId: string; status: SupportStatus; createdAt: string; lastActivityAt: string }[];
  /** Parcels a shop has marked as returned. */
  returned: { orderId: string; seller: string; at: string }[];
  /** Money staff have recorded sending back. Nothing appears here before that. */
  refunds: { id: string; orderId: string; amount: Money; at: string }[];
}
