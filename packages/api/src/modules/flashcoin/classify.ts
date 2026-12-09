import { FLASH_FACTS } from "@lazaada/shared";

/**
 * Pure rules for what an observed on-chain output means for one payment attempt. No I/O, so it is exhaustively
 * testable. The rule that matters: money that arrives in any way other than "exactly the quoted amount, to the
 * attempt's own address, before the quote expired, with enough confirmations" is NEVER credited automatically.
 * It goes to a person (UNDER_REVIEW) with the reason written down.
 */

export type FlashTxState = "DETECTED" | "UNCONFIRMED" | "CONFIRMING" | "CONFIRMED" | "REJECTED" | "ORPHANED" | "UNDER_REVIEW" | "EXPIRED";

export interface ObservedOutput {
  txid: string;
  vout: number;
  address: string;
  amountAtomic: bigint;
  /** Node's count: 0 in the mempool, negative when the wallet says the transaction was displaced by a reorg/conflict. */
  confirmations: number;
  blockHash: string | null;
  /** When Lazaada first saw this output (mempool or block). */
  firstSeenAt: Date;
  /** Coinbase outputs need chain maturity (100 blocks) before they are spendable. */
  generated?: boolean;
}

export interface ExpectedPayment {
  address: string;
  amountAtomic: bigint;
  quoteExpiresAt: Date;
  requiredConfirmations: number;
  /** The attempt/order is already paid, cancelled or expired: a new payment cannot be matched to it. */
  attemptClosed: boolean;
}

export type AmountMatch = "EXACT" | "UNDER" | "OVER";
export type Action = "WAIT" | "CREDIT" | "REVIEW" | "IGNORE" | "REVERSE";

export interface Classification {
  state: FlashTxState;
  amountMatch: AmountMatch | null;
  action: Action;
  reason: string;
}

export function amountMatch(received: bigint, expected: bigint): AmountMatch {
  if (received === expected) return "EXACT";
  return received < expected ? "UNDER" : "OVER";
}

/** Confirmations the output needs before it can count. A coinbase output needs the chain's maturity at least. */
export function neededConfirmations(o: Pick<ObservedOutput, "generated">, required: number): number {
  return o.generated ? Math.max(required, FLASH_FACTS.mainnet.coinbaseMaturity) : required;
}

/**
 * Classify ONE output against ONE attempt. `previous` is the state stored last time; it is what makes a
 * reorg visible: a payment that was CONFIRMED and now has fewer confirmations than required is reported as
 * ORPHANED with action REVERSE (recheck, alert admins, hold seller settlement), never left as paid.
 */
export function classifyOutput(out: ObservedOutput, exp: ExpectedPayment, previous: FlashTxState | null = null): Classification {
  if (out.address !== exp.address) {
    return { state: "REJECTED", amountMatch: null, action: "IGNORE", reason: "The output pays a different address than the one issued for this attempt." };
  }
  const match = amountMatch(out.amountAtomic, exp.amountAtomic);
  const needed = neededConfirmations(out, exp.requiredConfirmations);

  // 1. Displaced by a reorg or a conflicting spend.
  if (out.confirmations < 0) {
    return { state: "ORPHANED", amountMatch: match, action: previous === "CONFIRMED" || previous === "CONFIRMING" ? "REVERSE" : "WAIT", reason: "The transaction conflicts with the best chain (a reorganisation or a double spend). It does not count." };
  }
  if (previous === "CONFIRMED" && out.confirmations < needed) {
    return { state: "ORPHANED", amountMatch: match, action: "REVERSE", reason: `A payment that had ${needed} confirmations now has ${out.confirmations}: the chain was reorganised. Hold seller settlement and recheck.` };
  }

  // 2. Money that cannot be matched cleanly always goes to a person once it is on the chain.
  const onChain = out.confirmations >= 1;
  if (exp.attemptClosed) {
    return { state: "UNDER_REVIEW", amountMatch: match, action: onChain ? "REVIEW" : "WAIT", reason: "This attempt is already closed (paid, cancelled or expired), so this payment is a duplicate or a late payment and needs a person." };
  }
  if (out.firstSeenAt.getTime() > exp.quoteExpiresAt.getTime()) {
    return { state: "UNDER_REVIEW", amountMatch: match, action: onChain ? "REVIEW" : "WAIT", reason: "The payment was first seen after the quote expired, so the exchange rate it was priced at no longer applies." };
  }
  if (match === "UNDER") {
    return { state: "UNDER_REVIEW", amountMatch: match, action: onChain ? "REVIEW" : "WAIT", reason: `Underpayment: ${out.amountAtomic.toString()} of ${exp.amountAtomic.toString()} base units. It is never credited automatically.` };
  }
  if (match === "OVER") {
    return { state: "UNDER_REVIEW", amountMatch: match, action: onChain ? "REVIEW" : "WAIT", reason: `Overpayment: ${out.amountAtomic.toString()} of ${exp.amountAtomic.toString()} base units. A person decides about the excess.` };
  }

  // 3. A clean, on-time, exact payment: only confirmations remain.
  if (out.confirmations === 0) return { state: previous === null ? "DETECTED" : "UNCONFIRMED", amountMatch: match, action: "WAIT", reason: "Seen in the mempool; not in a block yet." };
  if (out.confirmations < needed) return { state: "CONFIRMING", amountMatch: match, action: "WAIT", reason: `${out.confirmations} of ${needed} confirmations.` };
  return { state: "CONFIRMED", amountMatch: match, action: "CREDIT", reason: `${out.confirmations} confirmations (needed ${needed}), exact amount, correct address, before expiry.` };
}

/**
 * Several outputs may reach one attempt's address (two transactions, or a retry). Only a single, clean output
 * is credited; any second output makes the whole attempt a manual review so nothing is double-credited.
 */
export function classifyAttempt(
  outputs: readonly ObservedOutput[],
  exp: ExpectedPayment,
  previous: ReadonlyMap<string, FlashTxState> = new Map(),
): { perOutput: Map<string, Classification>; creditKey: string | null; summary: Action } {
  const perOutput = new Map<string, Classification>();
  const live = outputs.filter((o) => o.address === exp.address);
  for (const o of outputs) perOutput.set(`${o.txid}:${o.vout}`, classifyOutput(o, exp, previous.get(`${o.txid}:${o.vout}`) ?? null));
  const counted = live.filter((o) => o.confirmations >= 0);
  if (counted.length > 1) {
    for (const o of counted) {
      const k = `${o.txid}:${o.vout}`;
      const c = perOutput.get(k);
      if (c && c.action !== "REVERSE") perOutput.set(k, { ...c, state: "UNDER_REVIEW", action: o.confirmations >= 1 ? "REVIEW" : "WAIT", reason: "More than one payment reached this attempt's address, so a person must decide; none is credited automatically." });
    }
    return { perOutput, creditKey: null, summary: "REVIEW" };
  }
  const credit = [...perOutput.entries()].find(([, c]) => c.action === "CREDIT");
  const reverse = [...perOutput.values()].some((c) => c.action === "REVERSE");
  return { perOutput, creditKey: credit ? credit[0] : null, summary: reverse ? "REVERSE" : credit ? "CREDIT" : [...perOutput.values()].some((c) => c.action === "REVIEW") ? "REVIEW" : "WAIT" };
}
