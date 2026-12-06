import { z } from "zod";
import { currencyCodeSchema } from "./index.js";

const decimal = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount like 45.50");
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, numbers and dashes");

export const adminProductCreateSchema = z.object({
  title: z.string().trim().min(2).max(200),
  categoryId: z.string().uuid(),
  sellerId: z.string().uuid(),
  price: decimal,
  compareAt: decimal.nullable().optional(),
  freeShipping: z.boolean().default(false),
  coinEligible: z.boolean().default(false),
  imageUrl: z.string().url().optional(),
});

export const adminProductPatchSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  price: decimal.optional(),
  compareAt: decimal.nullable().optional(),
  status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).optional(),
  freeShipping: z.boolean().optional(),
  coinEligible: z.boolean().optional(),
  categoryId: z.string().uuid().optional(),
  sellerId: z.string().uuid().optional(),
});

export const adminCategoryCreateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: slug.optional(),
  sort: z.number().int().min(0).max(999).default(0),
});
export const adminCategoryPatchSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  slug: slug.optional(),
  sort: z.number().int().min(0).max(999).optional(),
});

export const adminSellerCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(80),
  isMall: z.boolean().default(false),
});
export const adminSellerPatchSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  isMall: z.boolean().optional(),
  rating: z.number().min(0).max(5).optional(),
});

export const adminFxCreateSchema = z.object({
  quote: currencyCodeSchema.exclude(["GHS"]),
  rate: z.string().regex(/^\d{1,6}(\.\d{1,8})?$/, "Enter a rate like 0.0818"),
});
