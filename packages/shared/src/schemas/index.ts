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

export const productSortSchema = z.enum(["relevance", "sold", "price_asc", "price_desc", "newest"]);

export const productsQuerySchema = z.object({
  q: z.string().trim().min(1).optional(),
  category: z.string().optional(),
  minPrice: z.coerce.number().int().nonnegative().optional(),
  maxPrice: z.coerce.number().int().nonnegative().optional(),
  mall: z.enum(["true", "false"]).optional(),
  seller: z.string().optional(),
  sort: productSortSchema.default("sold"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ProductsQuery = z.infer<typeof productsQuerySchema>;


export const preferencesSchema = z.object({ displayCurrency: currencyCodeSchema });

/** Phone is optional; when present it must look like a dialable number. */
export const phoneSchema = z
  .string()
  .trim()
  .max(30)
  .regex(/^\+?[0-9 ()-]{6,30}$/, "Enter a valid phone number");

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
export const cartPatchSchema = z.object({ qty: z.number().int().min(1).max(99) });

export const addressInputSchema = z.object({
  name: z.string().min(1).max(100),
  phone: z.string().min(6).max(30),
  line1: z.string().min(1).max(200),
  city: z.string().min(1).max(100),
  region: z.string().min(1).max(100),
});
export const orderCreateSchema = z.object({
  address: addressInputSchema,
  shippingMethod: z.enum(["standard", "express"]).default("standard"),
  paymentMethod: z.enum(["momo", "cod"]).default("cod"),
});
export const reviewCreateSchema = z.object({
  productId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  body: z.string().min(1).max(2000),
});
