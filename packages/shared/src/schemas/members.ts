import { z } from "zod";

/** An amount of cedis typed by a person, above zero. */
const amount = z.string().trim().regex(/^\d{1,7}(\.\d{1,2})?$/, "Enter an amount like 45.50").refine((v) => Number(v) > 0, "Enter an amount above zero");
/** Sent by the screen with each submission, so a double click or a retry records it once. */
const onceKey = z.string().uuid();

export const walletAdjustSchema = z.object({
  direction: z.enum(["CREDIT", "DEBIT"]),
  bucket: z.enum(["CASH", "PROMO"]),
  amount,
  reason: z.string().trim().min(3, "Say why, in a few words").max(300),
  key: onceKey,
});

export const walletRequestSchema = z.object({
  kind: z.enum(["DEPOSIT", "WITHDRAWAL"]),
  amount,
  reference: z.string().trim().min(3, "Add the payment reference or where to send the money").max(200),
  key: onceKey,
});

export const walletDecisionSchema = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() });

export const memberPermissionsSchema = z
  .object({ canDeposit: z.boolean().optional(), canWithdraw: z.boolean().optional() })
  .strict()
  .refine((v) => v.canDeposit !== undefined || v.canWithdraw !== undefined, { message: "Send a permission to change" });

export const memberNoteSchema = z.object({ note: z.string().max(5000, "Keep the note under 5,000 characters") });

const message = z.string().trim().min(1, "Write a message").max(4000);
export const ticketCreateSchema = z.object({ subject: z.string().trim().min(3, "Add a subject").max(120), body: message });
export const ticketReplySchema = z.object({ body: message });
export const ticketStatusSchema = z.object({ status: z.enum(["OPEN", "CLOSED"]) });
