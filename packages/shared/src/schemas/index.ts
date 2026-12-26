import { formatPhone, normalizePhone } from "../phone.js";
import { normalizeState, normalizeZip } from "../address.js";
import { z } from "zod";
import { CURRENCY_CODES } from "../currency.js";
import { ORDER_VIEWS, RETURN_REASONS } from "../account.js";

export const currencyCodeSchema = z.enum(CURRENCY_CODES);

export const moneySchema = z.object({
  baseMinor: z.number().int(),
  baseCurrency: z.literal("USD"),
  displayMinor: z.number().int(),
  displayCurrency: currencyCodeSchema,
  formatted: z.string(),
  rate: z.string(),
  rateAsOf: z.string(),
});

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const productSortSchema = z.enum(["relevance", "sold", "best_selling", "price_asc", "price_desc", "newest"]);

export const productsQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  category: z.string().optional(),
  minPrice: z.coerce.number().int().nonnegative().optional(),
  maxPrice: z.coerce.number().int().nonnegative().optional(),
  mall: z.enum(["true", "false"]).optional(),
  seller: z.string().optional(),
  brand: z.string().trim().min(1).max(80).optional(),
  /** A storefront collection (a set of categories), see COLLECTIONS. */
  collection: z.string().max(40).optional(),
  inStock: z.enum(["true", "false"]).optional(),
  deals: z.enum(["true", "false"]).optional(),
  /** Specific products, e.g. "recently viewed" kept in the browser. */
  slugs: z.string().max(2000).optional(),
  sort: productSortSchema.default("sold"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ProductsQuery = z.infer<typeof productsQuerySchema>;


export const preferencesSchema = z.object({ displayCurrency: currencyCodeSchema });

/** Phone is optional on a profile; when present it is a US number or starts with + and a country code (see normalizePhone). */
export const phoneSchema = z
  .string()
  .trim()
  .max(30)
  .refine((v) => normalizePhone(v).ok, "Enter a 10-digit US phone number, for example (555) 234-5678.");

export const profileSchema = z.object({
  firstName: z.string().trim().min(1, "First name is required").max(60),
  lastName: z.string().trim().min(1, "Last name is required").max(60),
  phone: phoneSchema.optional().or(z.literal("")),
});
export type ProfileInput = z.infer<typeof profileSchema>;

export const cartAddSchema = z
  .object({
    variantId: z.string().uuid().optional(),
    productId: z.string().uuid().optional(),
    qty: z.number().int().min(1).max(99).default(1),
  })
  .refine((v) => v.variantId !== undefined || v.productId !== undefined, {
    message: "variantId or productId is required",
  });
export const cartPatchSchema = z
  .object({
    qty: z.number().int().min(1).max(99).optional(),
    /** Switch this line to another variant of the same product. */
    variantId: z.string().uuid().optional(),
  })
  .refine((v) => v.qty !== undefined || v.variantId !== undefined, { message: "qty or variantId is required" });

export const addressInputSchema = z.object({
  name: z.string().trim().min(1, "Enter the name of the person receiving the order").max(100),
  /** Saved the same way however it was typed: "(555) 234-5678" for a US number, "+" and the digits for any other. */
  phone: phoneSchema.transform((v) => {
    const r = normalizePhone(v);
    return r.ok ? formatPhone(r.key) : v;
  }),
  line1: z.string().trim().min(1, "Enter a street address").max(200),
  /** Apartment, suite or unit. */
  line2: z.string().trim().max(100).optional(),
  city: z.string().trim().min(1, "Enter a city").max(100),
  /** The state: "TX" or "Texas" in, "TX" out. */
  region: z
    .string()
    .trim()
    .min(1, "Choose a state")
    .max(100)
    .transform((v, ctx) => {
      const code = normalizeState(v);
      if (!code) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Choose a US state" });
      return code ?? v;
    }),
  /** ZIP code: 12345 or 12345-6789. */
  postalCode: z
    .string()
    .trim()
    .min(1, "Enter a ZIP code")
    .max(20)
    .transform((v, ctx) => {
      const zip = normalizeZip(v);
      if (!zip) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a ZIP code like 78701 or 78701-1234" });
      return zip ?? v;
    }),
});
export const orderCreateSchema = z.object({
  address: addressInputSchema,
  shippingMethod: z.enum(["standard", "express"]).default("standard"),
  // momo/cod keep the original recorded-payment flow. mtn/telecel/flash start a verified attempt.
  paymentMethod: z.enum(["momo", "cod", "mtn", "telecel", "flash", "card", "crypto", "paypal", "paypal_crypto", "paystack", "usdt", "zazapay"]).default("cod"),
  /** A voucher this customer has claimed. What it takes off is read from the voucher, never from the request. */
  voucherId: z.string().uuid().optional(),
});
export const reviewCreateSchema = z.object({
  productId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().min(1, "Write a few words about the product").max(2000),
});

export const recentlyViewedSchema = z.object({ productId: z.string().uuid() });

export const ordersQuerySchema = z.object({
  view: z.enum(ORDER_VIEWS).default("all"),
  /** The last order of the page before. */
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
});

export const returnRequestSchema = z.object({
  reason: z.enum(RETURN_REASONS),
  details: z.string().trim().min(1, "Tell us what is wrong").max(2000),
});
