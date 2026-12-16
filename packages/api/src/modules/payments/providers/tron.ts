/**
 * USDT (TRC-20) payment verification — the pure decision core.
 *
 * Given the details of a Tron transaction (as returned by a block explorer such as Tronscan) and what we
 * expected to be paid, this decides whether the payment is real, still pending, or must be rejected. It is
 * deliberately pure: it talks to no network and trusts no field blindly. A payment is only SUCCEEDED when a
 * USDT transfer of at least the required amount, to OUR address, on a confirmed transaction with enough
 * confirmations, is present. Anything short of that is PENDING (keep waiting) or FAILED (do not mark paid).
 *
 * This never asks a buyer for a key or secret. It only reads the public chain.
 */

/** Official Tether USD (USDT) contract on the Tron mainnet (TRC-20). Payments to any other contract are not USDT. */
export const USDT_TRC20_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

/** USDT on Tron has 6 decimal places. */
export const USDT_DECIMALS = 6;

/** Smallest-unit USDT owed for a US-dollar amount, at the fixed 1 USD = 1 USDT convention. Exact integers only. */
export function usdtUnitsForUsdMinor(usdMinor: bigint): bigint {
  // 1 USD = 100 cents = 1 USDT = 1_000_000 units, so 1 cent = 10_000 units.
  return usdMinor * 10_000n;
}

/** US cents represented by a count of USDT smallest units, floored (1 cent = 10_000 units). Dust below a cent is ignored. */
export function usdMinorForUsdtUnits(units: bigint): bigint {
  return units / 10_000n;
}

/** One TRC-20 transfer inside a transaction, as a block explorer reports it. Fields are optional on purpose. */
export interface Trc20Transfer {
  to_address?: string;
  from_address?: string;
  contract_address?: string;
  amount_str?: string;
  decimals?: number;
  symbol?: string;
}

/** The subset of a transaction-info response we rely on. Extra fields are ignored. */
export interface TronTxInfo {
  hash?: string;
  /** Whether the transaction is in a confirmed (not just broadcast) block. */
  confirmed?: boolean;
  confirmations?: number;
  /** When the block holding it was produced, in milliseconds since 1970. */
  timestamp?: number;
  /** Top-level execution result on some responses ("SUCCESS", "REVERT", "OUT_OF_ENERGY", …). */
  contractRet?: string;
  /** Execution result on other responses. */
  ret?: { contractRet?: string }[];
  /** True when the contract call reverted. Tronscan reports success only when contractRet is SUCCESS and this is false. */
  revert?: boolean;
  /** Multiple transfers (array) — the common shape. */
  trc20TransferInfo?: Trc20Transfer[];
  /** Single transfer (object) — some endpoints return this instead. */
  tokenTransferInfo?: Trc20Transfer;
}

export interface UsdtExpectation {
  /** Our receiving address (base58, starts with T). Compared exactly — base58 is case-sensitive. */
  toAddress: string;
  /** The least amount, in USDT smallest units, that counts as paid. */
  minUnits: bigint;
  /** How many confirmations before the payment is final. */
  requiredConfirmations: number;
  /** USDT contract to require; defaults to the official mainnet contract. */
  contract?: string;
}

export interface UsdtVerdict {
  status: "SUCCEEDED" | "PENDING" | "FAILED";
  confirmations: number;
  /** Total USDT units transferred to our address by the right contract (0 when none). */
  paidUnits: bigint;
  /** Why this verdict, for the audit trail. Never contains a secret. */
  reason: string;
}

function executionResult(info: TronTxInfo): string | null {
  if (typeof info.contractRet === "string" && info.contractRet.length > 0) return info.contractRet;
  const fromRet = info.ret?.find((r) => typeof r.contractRet === "string" && r.contractRet.length > 0)?.contractRet;
  return fromRet ?? null;
}

function transfers(info: TronTxInfo): Trc20Transfer[] {
  if (Array.isArray(info.trc20TransferInfo)) return info.trc20TransferInfo;
  if (info.tokenTransferInfo) return [info.tokenTransferInfo];
  return [];
}

function toUnits(amount: string | undefined): bigint {
  if (!amount) return 0n;
  if (!/^\d+$/.test(amount.trim())) return 0n; // base-unit integer only; never parse a float
  return BigInt(amount.trim());
}

/**
 * Decide the state of a USDT (TRC-20) payment. Pure. Returns FAILED rather than throwing on bad input, so a
 * malformed explorer response can never be read as "paid".
 */
export function classifyUsdtPayment(info: TronTxInfo | null | undefined, expect: UsdtExpectation): UsdtVerdict {
  const contract = expect.contract ?? USDT_TRC20_CONTRACT;
  const confirmations = Number.isFinite(info?.confirmations) ? Math.max(0, Math.floor(info!.confirmations!)) : 0;

  if (!info) return { status: "FAILED", confirmations: 0, paidUnits: 0n, reason: "No transaction found for that reference." };

  const result = executionResult(info);
  if (result !== null && result !== "SUCCESS") {
    return { status: "FAILED", confirmations, paidUnits: 0n, reason: `The transaction did not succeed on-chain (${result}).` };
  }
  if (info.revert === true) {
    return { status: "FAILED", confirmations, paidUnits: 0n, reason: "The transaction was reverted on-chain." };
  }

  // Sum only transfers of the right token to our exact address.
  let paidUnits = 0n;
  for (const t of transfers(info)) {
    const toOurAddress = (t.to_address ?? "").trim() === expect.toAddress.trim();
    const isUsdt = (t.contract_address ?? "").trim() === contract.trim();
    if (toOurAddress && isUsdt) paidUnits += toUnits(t.amount_str);
  }

  if (paidUnits === 0n) {
    return { status: "FAILED", confirmations, paidUnits: 0n, reason: "No USDT (TRC-20) transfer to the expected address in this transaction." };
  }
  if (paidUnits < expect.minUnits) {
    return { status: "FAILED", confirmations, paidUnits, reason: `Underpaid: received ${paidUnits} units, needed at least ${expect.minUnits}.` };
  }

  // Right token, right address, enough value — now it is only a question of finality.
  if (info.confirmed === false || confirmations < expect.requiredConfirmations) {
    return { status: "PENDING", confirmations, paidUnits, reason: `Payment seen; waiting for ${expect.requiredConfirmations} confirmations (${confirmations} so far).` };
  }

  return { status: "SUCCEEDED", confirmations, paidUnits, reason: `Confirmed USDT payment of ${paidUnits} units with ${confirmations} confirmations.` };
}

/** A public explorer link for staff to double-check a transaction by hand. */
export function tronscanTxUrl(hash: string): string {
  return `https://tronscan.org/#/transaction/${encodeURIComponent(hash)}`;
}
