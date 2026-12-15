/**
 * Bank-transfer payment details shown to buyers who choose to pay by bank transfer. The account below is the
 * MERCHANT's own receiving account — the same details that appear on an invoice so a payer can send money. No
 * buyer banking credential is ever asked for, shown or stored here.
 *
 * PLACEHOLDERS: replace the values below with the real receiving account before this method is offered. For
 * production prefer serving these from server config (an environment variable) rather than the client bundle;
 * this constant backs the standalone /pay/bank page until that wiring lands, mirroring lib/crypto.ts.
 */

export interface BankAccountDetails {
  bankName: string;
  accountName: string;
  accountNumber: string;
  /** Branch, sort code or routing number — the label a bank uses varies. Leave empty when not used. */
  branch: string;
}

/** TODO: replace with the real merchant receiving account. These are obvious placeholders, not a real account. */
export const BANK_ACCOUNT: BankAccountDetails = {
  bankName: "«Your bank name»",
  accountName: "Lazaada Marketplace",
  accountNumber: "0000000000",
  branch: "«Branch / sort code»",
};

export const BANK_TRANSFER_LABEL = "Bank transfer";

/** What the buyer must get right, so a transfer can be matched to their order and credited without delay. */
export const BANK_TRANSFER_WARNINGS = [
  "Send the exact amount shown for your order — a different amount delays matching.",
  "Put your order number in the payment reference/description so we can match your transfer.",
  "Your order is marked paid once we confirm the transfer has arrived; bank transfers can take a few hours.",
] as const;
