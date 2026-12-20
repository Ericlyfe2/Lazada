/** Member accounts as staff and the member themselves see them: wallet records, requests and support tickets. */

/** The wallet is a ledger in Ghana cedis. It is a record kept by staff: it moves no money and cannot pay at checkout. */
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

export interface WalletView {
  walletCode: string;
  canDeposit: boolean;
  canWithdraw: boolean;
  summary: WalletSummary;
  transactions: WalletTx[];
  requests: WalletRequestDto[];
}

export type TicketStatus = "OPEN" | "ANSWERED" | "CLOSED";

export interface TicketDto {
  id: string;
  subject: string;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  messages: { id: string; fromStaff: boolean; body: string; at: string }[];
}
