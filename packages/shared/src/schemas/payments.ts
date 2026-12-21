import { z } from "zod";
import { PAYMENT_ATTEMPT_STATUSES, PAYMENT_PROVIDERS, PAYPAL_METHODS, STRIPE_METHODS, ZAZAPAY_COIN_IDS } from "../payments.js";

/** Starts an online payment attempt. The amount is never supplied by the client. */
export const paymentInitiateSchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS),
  // Optional because Flashcoin has no wallet number; the service enforces it for wallets.
  phone: z.string().trim().min(7).max(32).optional(),
  // Only for Stripe: pay by card, or by stablecoin. Defaults to card.
  stripeMethod: z.enum(STRIPE_METHODS).optional(),
  // Only for PayPal: a PayPal balance or card, or crypto. Defaults to paypal.
  paypalMethod: z.enum(PAYPAL_METHODS).optional(),
  // Only for ZazaPay, which needs it: the coin and network the customer will send.
  coin: z.enum(ZAZAPAY_COIN_IDS).optional(),
  // Stable per checkout click. A retry after a timeout reuses it and cannot create a second attempt.
  idempotencyKey: z.string().trim().min(8).max(120),
}).refine((v) => v.provider !== "ZAZAPAY" || v.coin !== undefined, { path: ["coin"], message: "Choose a coin and network" });
export type PaymentInitiateInput = z.infer<typeof paymentInitiateSchema>;

/** The buyer's on-chain transaction hash for a USDT payment. A public reference, never a key or secret. */
export const usdtTxidSchema = z.object({
  txid: z.string().trim().min(64).max(80),
});
export type UsdtTxidInput = z.infer<typeof usdtTxidSchema>;

export const paymentAttemptQuerySchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS).optional(),
  status: z.enum(PAYMENT_ATTEMPT_STATUSES).optional(),
  q: z.string().trim().min(1).max(120).optional(),
  from: z.coerce.date().optional(),
  // a day without a time means the whole of that day
  to: z.preprocess((v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.999Z` : v), z.coerce.date().optional()),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  take: z.coerce.number().int().min(1).max(100).default(25),
});
export type PaymentAttemptQuery = z.infer<typeof paymentAttemptQuerySchema>;
