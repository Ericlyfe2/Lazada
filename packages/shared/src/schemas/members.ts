import { z } from "zod";
import { ZAZAPAY_COIN_IDS } from "../payments.js";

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

/** Adding money with crypto. Only the amount and the coin come from the member; what is credited is decided from ZazaPay's answer. */
export const walletDepositSchema = z.object({ amount, coin: z.enum(ZAZAPAY_COIN_IDS), key: onceKey }).strict();

export const walletDecisionSchema = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() });

export const memberPermissionsSchema = z
  .object({ canDeposit: z.boolean().optional(), canWithdraw: z.boolean().optional() })
  .strict()
  .refine((v) => v.canDeposit !== undefined || v.canWithdraw !== undefined, { message: "Send a permission to change" });

export const memberNoteSchema = z.object({ note: z.string().max(5000, "Keep the note under 5,000 characters") });
