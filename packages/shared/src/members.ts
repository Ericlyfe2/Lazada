/** Member accounts as staff and the member themselves see them: wallet records, requests and support tickets. */

import type { ZazapayPaymentView } from "./payments.js";

/** The wallet is a ledger in Ghana cedis. Staff record what they confirm, and a ZazaPay deposit is credited once ZazaPay confirms it. It cannot pay at checkout. */
export const WALLET_CURRENCY = "GHS" as const;

export type WalletTxKind = "DEPOSIT" | "WITHDRAWAL" | "CREDIT" | "DEBIT" | "PROMO_CREDIT" | "PROMO_DEBIT";
export type WalletRequestKind = "DEPOSIT" | "WITHDRAWAL";
export type WalletRequestStatus = "PENDING" | "APPROVED" | "REJECTED";

/** All amounts in pesewas. */
export interface WalletSummary {
  /** Money that belongs to the member: deposits and credits, less withdrawals and debits. */
  balanceMinor: number;
  depositsMinor: number;
  withdrawalsMinor: number;
  /** Promotional credit. Never part of the balance and never withdrawable. */
  promoMinor: number;
  /** Set aside for withdrawal requests still waiting for a decision. */
  heldMinor: number;
}

export interface WalletTx {
  id: string;
  kind: WalletTxKind;
  amountMinor: number;
  reason: string;
  at: string;
  /** The staff member who recorded it; null for members looking at their own history. */
  by: string | null;
}

export interface WalletRequestDto {
  id: string;
  kind: WalletRequestKind;
  amountMinor: number;
  reference: string;
  status: WalletRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
}

/** A crypto deposit. PENDING: nothing has arrived. PROCESSING: part has. REVIEW: money arrived, and a person must decide. */
export const WALLET_DEPOSIT_STATUSES = ["PENDING", "PROCESSING", "SUCCESSFUL", "FAILED", "CANCELLED", "EXPIRED", "REVIEW", "REJECTED"] as const;
export type WalletDepositStatus = (typeof WALLET_DEPOSIT_STATUSES)[number];

export interface WalletDepositDto {
  id: string;
  reference: string;
  status: WalletDepositStatus;
  /** Pesewas credited when the payment is confirmed: exactly what the member asked for. */
  amountMinor: number;
  /** Where to send the coins and how many. Null when there is nothing to send. */
  payment: ZazapayPaymentView | null;
  asset: string;
  network: string;
  received: string;
  /** Why it is not done, in words for the member. */
  note: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface WalletDepositsView {
  /** Whether a new crypto deposit can be started now. */
  available: boolean;
  items: WalletDepositDto[];
}

export interface WalletView {
  walletCode: string;
  canDeposit: boolean;
  canWithdraw: boolean;
  summary: WalletSummary;
  transactions: WalletTx[];
  requests: WalletRequestDto[];
}
