import { z } from "zod";

const amount = z.string().trim().regex(/^\d{1,7}(\.\d{1,2})?$/, "Enter an amount like 10.00").refine((v) => Number(v) > 0, "Enter an amount above zero");
const date = z.string().datetime({ message: "Enter a date and time" });
// compared in whole cents, so 0.1 + 0.2 never decides anything about money
const cents = (v: string): number => Math.round(Number(v) * 100);

/** Every term is typed by an admin. None has a default, so none can be left to the software by accident. */
export const adminVoucherCreateSchema = z
  .object({
    name: z.string().trim().min(3, "Give it a name shoppers will recognise").max(60),
    discount: amount,
    minOrder: amount,
    budget: amount,
    startsAt: date,
    endsAt: date,
  })
  .strict()
  .superRefine((v, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (cents(v.minOrder) < cents(v.discount)) fail("minOrder", "The minimum order cannot be less than the discount");
    if (cents(v.budget) < cents(v.discount)) fail("budget", "The budget must cover at least one voucher");
    if (Date.parse(v.endsAt) <= Date.parse(v.startsAt)) fail("endsAt", "The end must be after the start");
    else if (Date.parse(v.endsAt) <= Date.now()) fail("endsAt", "The end must be in the future");
  });

/** What may change later. The discount and the minimum may not: shoppers claimed the voucher on those terms. */
export const adminVoucherPatchSchema = z
  .object({ paused: z.boolean().optional(), budget: amount.optional(), endsAt: date.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

/** The voucher the shopper picked at checkout, if any. */
export const cartQuerySchema = z.object({ voucherId: z.string().uuid().optional() });
