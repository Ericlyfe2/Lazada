import type { TronConfig } from "../config.js";
import { classifyUsdtPayment, tronscanTxUrl, usdMinorForUsdtUnits, usdtUnitsForUsdMinor } from "./tron.js";
import { fetchTronscanTx, isTronTxHash } from "./tronscan.js";
import type { HttpFn, ProviderClient, ProviderResult, RequestToPay } from "./types.js";

/**
 * USDT (TRC-20) on Tron — a receive-only crypto provider. There is no API to "request" a payment: the buyer sends
 * USDT to the merchant address themselves, then submits their transaction hash, which becomes the attempt's
 * providerReference. `status` then reads the public chain through Tronscan and decides whether it is confirmed.
 *
 * It never asks the buyer for a key, seed or wallet password — only the public transaction hash of a payment they
 * have already made. Amount-matching is left to the service's `collected` check (exact USD only), so an under- or
 * over-payment goes to review rather than silently marking the order paid.
 */
export const USDT_NETWORK_LABEL = "USDT · TRC-20 (Tron network)";

function usdtDecimal(amountMinor: bigint): string {
  return (Number(amountMinor) / 100).toFixed(2);
}

export function createUsdtClient(cfg: TronConfig, http: HttpFn): ProviderClient {
  const instructionsFor = (amountMinor: bigint, extra = ""): string =>
    `Send exactly ${usdtDecimal(amountMinor)} USDT on the Tron (TRC-20) network to ${cfg.address}, then paste your transaction ID (TxID) to confirm. Your order is marked paid automatically once the transfer reaches ${cfg.requiredConfirmations} confirmations.${extra}`;

  return {
    provider: "USDT_TRC20",

    requestToPay(input: RequestToPay): Promise<ProviderResult> {
      return Promise.resolve({
        status: "PENDING",
        providerReference: null,
        failure: null,
        instructions: instructionsFor(input.amountMinor),
        detail: { network: "tron-trc20", amountUnits: usdtUnitsForUsdMinor(input.amountMinor).toString(), address: cfg.address },
      });
    },

    async status(providerReference: string): Promise<ProviderResult> {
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
      // minUnits: 1 accepts any positive confirmed transfer to our address; the service's exact `collected` match
      // then enforces the invoiced amount, so under/over-payment is reviewed, not auto-accepted.
      const verdict = classifyUsdtPayment(info, { toAddress: cfg.address, minUnits: 1n, requiredConfirmations: cfg.requiredConfirmations, contract: cfg.contract });

      if (verdict.status === "SUCCEEDED") {
        return {
          status: "SUCCEEDED",
          providerReference,
          failure: null,
          instructions: null,
          collected: { amountMinor: usdMinorForUsdtUnits(verdict.paidUnits), currency: "USD" },
          detail: { confirmations: verdict.confirmations, paidUnits: verdict.paidUnits.toString(), explorerUrl: tronscanTxUrl(providerReference) },
        };
      }
      if (verdict.status === "FAILED") {
        return {
          status: "FAILED",
          providerReference,
          failure: { code: "USDT_NOT_VERIFIED", message: verdict.reason },
          instructions: null,
          detail: { confirmations: verdict.confirmations, explorerUrl: tronscanTxUrl(providerReference) },
        };
      }
      return {
        status: "PENDING",
        providerReference,
        failure: null,
        instructions: `We can see your transaction. ${verdict.reason}`,
        detail: { confirmations: verdict.confirmations, explorerUrl: tronscanTxUrl(providerReference) },
      };
    },
  };
}
