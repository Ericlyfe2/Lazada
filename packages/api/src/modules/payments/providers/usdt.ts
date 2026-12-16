import { minorToDecimalString } from "@lazaada/shared";
import type { TronConfig } from "../config.js";
import { classifyUsdtPayment, tronscanTxUrl, usdtUnitsForUsdMinor } from "./tron.js";
import { fetchTronscanTx, isTronTxHash } from "./tronscan.js";
import type { ChainExpectation, HttpFn, ProviderClient, ProviderResult, RequestToPay } from "./types.js";

/**
 * USDT (TRC-20) on Tron — a receive-only crypto provider. There is no API to "request" a payment: the buyer sends
 * USDT to the merchant address themselves, then submits their transaction hash, which becomes the attempt's
 * providerReference. `status` then reads the public chain through Tronscan and decides whether it is confirmed.
 *
 * It never asks the buyer for a key, seed or wallet password — only the public transaction hash of a payment they
 * have already made. A hash is public and says nothing about which order it was for, so a transfer only pays an
 * order when it was made after the order and carries that order's own exact amount (the price plus a fraction of a
 * cent). Any other amount goes to review rather than marking the order paid.
 */
export const USDT_NETWORK_LABEL = "USDT · TRC-20 (Tron network)";

/** Token units (6 decimals) as USDT with 4 decimals, the precision we ask for. Exact integers only. */
export const usdtAmount = (units: bigint): string => minorToDecimalString(units / 100n, 4);

/** How far the chain's clock may be behind ours. */
const CLOCK_SKEW_MS = 2 * 60_000;

export function createUsdtClient(cfg: TronConfig, http: HttpFn): ProviderClient {
  const instructionsFor = (units: bigint): string =>
    `Send exactly ${usdtAmount(units)} USDT on the Tron (TRC-20) network to ${cfg.address}, then paste your transaction ID (TxID) to confirm. Your order is marked paid automatically once the transfer reaches ${cfg.requiredConfirmations} confirmations.`;

  return {
    provider: "USDT_TRC20",

    requestToPay(input: RequestToPay): Promise<ProviderResult> {
      const units = input.usdtUnits ?? usdtUnitsForUsdMinor(input.amountMinor);
      return Promise.resolve({
        status: "PENDING",
        providerReference: null,
        failure: null,
        instructions: instructionsFor(units),
        detail: { network: "tron-trc20", amountUnits: units.toString(), address: cfg.address },
      });
    },

    async status(providerReference: string, expect?: ChainExpectation): Promise<ProviderResult> {
      // No usable hash yet (or a malformed one): keep waiting rather than fail the attempt.
      if (!isTronTxHash(providerReference)) {
        return { status: "PENDING", providerReference, failure: null, instructions: null };
      }

      const info = await fetchTronscanTx(providerReference, { http, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
      // Not indexed yet is not a failure: the buyer may have only just broadcast it, so keep waiting.
      if (info === null) {
        return {
          status: "PENDING",
          providerReference,
          failure: null,
          instructions: "We can't see this transaction on-chain yet. If you have just paid, wait a minute and check again.",
          detail: { explorerUrl: tronscanTxUrl(providerReference) },
        };
      }
      // minUnits: 1 accepts any positive transfer to our address; which order it pays is decided below.
      const verdict = classifyUsdtPayment(info, { toAddress: cfg.address, minUnits: 1n, requiredConfirmations: cfg.requiredConfirmations, contract: cfg.contract });

      if (verdict.status === "FAILED") {
        return {
          status: "FAILED",
          providerReference,
          failure: { code: "USDT_NOT_VERIFIED", message: verdict.reason },
          instructions: null,
          detail: { confirmations: verdict.confirmations, explorerUrl: tronscanTxUrl(providerReference) },
        };
      }
      // Without knowing what the order asked for, nothing can be accepted. A transfer older than the order is somebody
      // else's, or an earlier one of the buyer's: keep the attempt open so they can paste the right one.
      const madeAt = info.timestamp;
      if (!expect || madeAt === undefined || madeAt < expect.notBefore.getTime() - CLOCK_SKEW_MS) {
        return {
          status: "PENDING",
          providerReference,
          failure: null,
          instructions: "That transaction was not made for this order: it is older than the order. Paste the transaction ID of the payment you sent for it.",
          detail: { explorerUrl: tronscanTxUrl(providerReference), olderThanOrder: true },
        };
      }
      if (verdict.status === "SUCCEEDED") {
        const exact = verdict.paidUnits === expect.units;
        return {
          status: "SUCCEEDED",
          providerReference,
          failure: null,
          instructions: null,
          // Any other amount is reported as a different currency, which sends the attempt to a person.
          collected: exact ? { amountMinor: expect.amountMinor, currency: "USD" } : { amountMinor: verdict.paidUnits, currency: "USDT units" },
          detail: { confirmations: verdict.confirmations, paidUnits: verdict.paidUnits.toString(), explorerUrl: tronscanTxUrl(providerReference) },
        };
      }
      return {
        status: "PENDING",
        providerReference,
        failure: null,
        // The money is on the chain, only not final yet: the time limit must not close the attempt now.
        inFlight: true,
        instructions: `We can see your transaction. ${verdict.reason}`,
        detail: { confirmations: verdict.confirmations, explorerUrl: tronscanTxUrl(providerReference) },
      };
    },
  };
}
