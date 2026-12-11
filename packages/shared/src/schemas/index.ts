import { normalizePhone } from "../phone.js";
import { z } from "zod";
import { CURRENCY_CODES } from "../currency.js";

export const currencyCodeSchema = z.enum(CURRENCY_CODES);

export const moneySchema = z.object({
  baseMinor: z.number().int(),
  baseCurrency: z.literal("GHS"),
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

/** Phone is optional on a profile; when present it starts with + or 0 (see normalizePhone). */
export const phoneSchema = z
  .string()
  .trim()
  .max(30)
  .refine((v) => normalizePhone(v).ok, "Start your number with + or 0, for example 0241234567.");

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
  phone: phoneSchema,
  line1: z.string().trim().min(1, "Enter a street address").max(200),
  city: z.string().trim().min(1, "Enter a city").max(100),
  region: z.string().trim().min(1, "Enter a region").max(100),
});
export const orderCreateSchema = z.object({
  address: addressInputSchema,
  shippingMethod: z.enum(["standard", "express"]).default("standard"),
  // momo/cod keep the original recorded-payment flow. mtn/telecel/flash start a verified attempt.
  paymentMethod: z.enum(["momo", "cod", "mtn", "telecel", "flash"]).default("cod"),
});
export const reviewCreateSchema = z.object({
  productId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  body: z.string().min(1).max(2000),
});
