import { z } from "zod";
import { currencyCodeSchema } from "./index.js";
import { ADMIN_ROLES } from "../permissions.js";

const decimal = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/, "Enter an amount like 45.50");
const positive = decimal.refine((v) => Number(v) > 0, "Enter an amount above zero");
const stock = z.number().int().min(0).max(1_000_000);
const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, numbers and dashes");

export const adminProductCreateSchema = z.object({
  title: z.string().trim().min(2).max(200),
  categoryId: z.string().uuid(),
  sellerId: z.string().uuid(),
  price: positive,
  compareAt: positive.nullable().optional(),
  freeShipping: z.boolean().default(false),
  coinEligible: z.boolean().default(false),
  imageUrl: z.string().url().optional(),
  stock: stock.default(50),
});

export const adminProductPatchSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  price: positive.optional(),
  compareAt: positive.nullable().optional(),
  status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).optional(),
  freeShipping: z.boolean().optional(),
  coinEligible: z.boolean().optional(),
  categoryId: z.string().uuid().optional(),
  sellerId: z.string().uuid().optional(),
  stock: stock.optional(),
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
  ownerEmail: z.string().trim().toLowerCase().email("Enter the owner's account email"),
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(80),
  isMall: z.boolean().default(false),
});
export const adminSellerPatchSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  isMall: z.boolean().optional(),
  rating: z.number().min(0).max(5).optional(),
  status: z.enum(["PENDING", "APPROVED", "SUSPENDED", "REJECTED"]).optional(),
  reason: z.string().trim().max(300).optional(),
});

export const adminFxCreateSchema = z.object({
  quote: currencyCodeSchema.exclude(["GHS"]),
  rate: z.string().regex(/^\d{1,6}(\.\d{1,8})?$/, "Enter a rate like 0.0818"),
});

const optionalText = (max: number) => z.string().trim().max(max).optional();
export const sellerApplySchema = z.object({
  name: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(80),
  contactName: z.string().trim().min(2, "Enter your full name").max(120),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{6,30}$/, "Enter a valid phone number"),
  description: z.string().trim().min(2, "Say what the shop sells").max(500),
  category: optionalText(80),
  address: optionalText(200),
  returnPolicy: optionalText(1000),
});
export type SellerApplication = z.infer<typeof sellerApplySchema>;
/** What a seller may set on their own products: no seller, mall or coin fields. */
export const sellerProductCreateSchema = adminProductCreateSchema.omit({ sellerId: true, coinEligible: true });
export const sellerProductPatchSchema = adminProductPatchSchema.omit({ sellerId: true, coinEligible: true });

export const uploadSchema = z.object({
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"], { message: "Use a JPG, PNG or WebP photo" }),
  size: z.number().int().positive().max(5 * 1024 * 1024, "The photo must be 5 MB or smaller"),
});
export const shipmentPatchSchema = z.object({ status: z.enum(["SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"]) });
const transferReference = z.string({ required_error: "Enter the transaction reference" }).trim().min(1, "Enter the transaction reference").max(80);
export const paymentPatchSchema = z.object({ status: z.enum(["PAID", "REFUNDED"]), reference: transferReference });
export const refundCreateSchema = z.object({ amount: z.string().regex(/^\d+\.\d{2}$/), reference: transferReference });
const percent = z.number().min(0).max(50).multipleOf(0.01);
export const commissionSchema = z.object({ percent });
export const shopCommissionSchema = z.object({ percent: percent.nullable() });
export const payoutCreateSchema = z.object({
  sellerId: z.string().uuid(),
  amount: z.string().regex(/^\d+\.\d{2}$/),
  reference: z.string().trim().min(1, "Enter the transfer reference").max(80),
});
/** Filters and pagination for the admin payment list. Unknown query values are refused, not ignored. */
const endOfDay = (v: unknown): unknown => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.999Z` : v);

/** Just a date window, for the overview and the reconciliation report. */
export const adminPaymentWindowSchema = z
  .object({ from: z.coerce.date().optional(), to: z.preprocess(endOfDay, z.coerce.date().optional()) })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "The start date must be before the end date", path: ["from"] });
export type AdminPaymentQuery = z.infer<typeof adminPaymentQuerySchema>;

export const adminPaymentQuerySchema = z
  .object({
    status: z.enum(["PENDING", "PAID", "REFUNDED", "VOID"]).optional(),
    method: z.enum(["MOMO", "COD", "MTN_MOMO", "TELECEL_CASH", "FLASH"]).optional(),
    // verified: a provider confirmed it; manual: recorded paid by hand; unverified: everything not confirmed.
    verification: z.enum(["verified", "manual", "unverified"]).optional(),
    q: z.string().trim().min(1).max(120).optional(),
    from: z.coerce.date().optional(),
    // a day without a time means the whole of that day
    to: z.preprocess((v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59.999Z` : v), z.coerce.date().optional()),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    take: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "The start date must be before the end date", path: ["from"] });

/** Changing staff access: either turn it off, or give a role. A role without access is refused. */
export const adminUserRolePatchSchema = z
  .object({
    isAdmin: z.boolean().optional(),
    role: z.enum(ADMIN_ROLES).nullable().optional(),
  })
  .refine((v) => v.isAdmin !== undefined || v.role !== undefined, { message: "Send isAdmin or role" })
  .refine((v) => v.isAdmin !== true || v.role !== undefined, { message: "Choose a role for an admin", path: ["role"] })
  .refine((v) => v.isAdmin !== false || v.role === undefined, { message: "Turn access off instead of setting a role", path: ["isAdmin"] });
// Back-compat alias for existing code/tests.
export const adminUserPatchSchema = adminUserRolePatchSchema;

export const adminUserProfilePatchSchema = z
  .object({
    firstName: z.string().trim().max(60).optional(),
    lastName: z.string().trim().max(60).optional(),
    phone: z.string().trim().max(30).optional().or(z.literal("")),
    locale: z.string().trim().min(2).max(20).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Send at least one field to update" });

export const adminUserStatusPatchSchema = z.object({
  status: z.enum(["ACTIVE", "SUSPENDED", "DISABLED"]),
  reason: z.string().trim().max(300).optional(),
});

export const adminUserDeleteSchema = z.object({
  reason: z.string().trim().max(300).optional(),
  confirm: z.literal(true),
});

export const adminPasswordResetSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export const adminUsersQuerySchema = z.object({
  q: z.string().trim().max(100).default(""),
  status: z.enum(["ACTIVE", "SUSPENDED", "DISABLED"]).optional(),
  role: z.enum(ADMIN_ROLES).optional(),
  isAdmin: z.enum(["true", "false"]).optional(),
  deleted: z.enum(["active", "deleted", "all"]).default("active"),
  sort: z.enum(["newest", "oldest", "email", "last_login", "orders"]).default("newest"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  take: z.coerce.number().int().min(1).max(200).default(25),
});

/** Search and paging for the admin lists. Each route picks its own page size when none is asked for. */
export const adminListQuerySchema = z.object({
  q: z.string().trim().max(100).default(""),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  take: z.coerce.number().int().min(1).max(200).optional(),
});
