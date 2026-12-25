import type { Money } from "./money.js";

/**
 * Where a voucher stands for the shopper looking at it.
 * OPEN: can be claimed. GONE: every one the budget covers is claimed. READY: claimed, not used yet.
 * HELD: on an order of theirs that is not paid yet. USED: on an order. PAUSED and ENDED: claimed, but checkout does not take it.
 */
export type VoucherState = "OPEN" | "GONE" | "READY" | "HELD" | "USED" | "PAUSED" | "ENDED";

export interface VoucherView {
  id: string;
  name: string;
  discount: Money;
  /** The least the items must come to, before delivery and the service fee. */
  minOrder: Money;
  endsAt: string;
  state: VoucherState;
  /** The order it is on (HELD and USED). */
  orderId: string | null;
}

export type AdminVoucherStatus = "SCHEDULED" | "LIVE" | "PAUSED" | "ALL_CLAIMED" | "ENDED";

/** Dollar amounts are exact decimal strings, e.g. "10.00". */
export interface AdminVoucher {
  id: string;
  name: string;
  discount: string;
  minOrder: string;
  budget: string;
  startsAt: string;
  endsAt: string;
  status: AdminVoucherStatus;
  /** How many shoppers have claimed one, and how many the budget covers. */
  claimed: number;
  limit: number;
  /** Orders it is on, and what it took off them. A cancelled order does not count. */
  used: number;
  given: string;
  createdBy: string;
  createdAt: string;
}
