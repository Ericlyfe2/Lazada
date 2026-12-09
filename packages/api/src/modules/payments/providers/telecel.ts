import { createHmac } from "node:crypto";
import { minorToDecimalString } from "@lazaada/shared";
import type { TelecelConfig } from "../config.js";
import { providerError, type HttpFn, type ProviderClient, type ProviderResult, type RequestToPay } from "./types.js";

/**
 * Telecel Cash adapter.
 *
 * Telecel does not publish a public self-serve collection API; collections run through an approved
 * merchant/aggregator contract. This client therefore targets a documented aggregator surface and is
 * only constructed when every aggregator variable is present AND `PAYMENTS_LIVE=true`. It is labelled
 * as an aggregator integration everywhere it is shown — it never claims to be a Telecel-direct API.
 *
 * Expected contract:
 *   POST {base}/v1/collections        -> 201|202 { id, status, instructions? }
 *   GET  {base}/v1/collections/{id}   -> 200 { status, instructions?, failure? }
 *   Auth: X-Api-Key + X-Timestamp + X-Signature = HMAC-SHA256(secret, `${ts}.${apiKey}.${body}`)
 *   Webhook: X-Signature = HMAC-SHA256(webhookSecret, rawBody)
 */
export function createTelecelClient(cfg: TelecelConfig, http: HttpFn): ProviderClient {
  const sign = (timestamp: string, body: string): string =>
    createHmac("sha256", cfg.apiSecret).update(`${timestamp}.${cfg.apiKey}.${body}`).digest("hex");

  const headers = (body: string): Record<string, string> => {
    const timestamp = String(Date.now());
    return {
      "X-Api-Key": cfg.apiKey,
      "X-Timestamp": timestamp,
      "X-Signature": sign(timestamp, body),
      "Content-Type": "application/json",
    };
  };

  function toResult(data: { status?: unknown; id?: unknown; instructions?: unknown; failure?: unknown }): ProviderResult {
    const status = typeof data.status === "string" ? data.status.toLowerCase() : "";
    const providerReference = typeof data.id === "string" ? data.id : null;
    const instructions = typeof data.instructions === "string" ? data.instructions : null;
    if (status === "successful" || status === "succeeded" || status === "success") {
      return { status: "SUCCEEDED", providerReference, failure: null, instructions: null, detail: { providerStatus: status } };
    }
    if (status === "failed" || status === "cancelled" || status === "canceled" || status === "expired") {
      const f = typeof data.failure === "object" && data.failure !== null ? (data.failure as { code?: unknown; message?: unknown }) : {};
      return {
        status: "FAILED",
        providerReference,
        failure: {
          code: typeof f.code === "string" ? f.code : "TELECEL_FAILED",
          message: typeof f.message === "string" ? f.message : "The Telecel Cash payment failed",
        },
        instructions: null,
        detail: { providerStatus: status },
      };
    }
    return {
      status: "PENDING",
      providerReference,
      failure: null,
      instructions: instructions ?? "Approve the Telecel Cash prompt on your phone.",
      detail: { providerStatus: status || "pending" },
    };
  }

  return {
    provider: "TELECEL_CASH",
    async requestToPay(input: RequestToPay): Promise<ProviderResult> {
      const body = JSON.stringify({
        reference: input.internalReference,
        msisdn: input.phone,
        amount: minorToDecimalString(input.amountMinor, 2),
        currency: "GHS",
        description: input.description,
      });
      const res = await http(`${cfg.baseUrl}/v1/collections`, { method: "POST", headers: headers(body), body });
      if (res.status !== 201 && res.status !== 202) throw providerError(res, "TELECEL_REQUEST_FAILED");
      let data: { id?: unknown; status?: unknown; instructions?: unknown };
      try {
        data = JSON.parse(res.body) as typeof data;
      } catch {
        throw providerError(res, "TELECEL_REQUEST_FAILED");
      }
      return toResult(data);
    },
    async status(providerReference: string): Promise<ProviderResult> {
      const body = "";
      const res = await http(`${cfg.baseUrl}/v1/collections/${encodeURIComponent(providerReference)}`, { method: "GET", headers: headers(body) });
      if (res.status < 200 || res.status >= 300) throw providerError(res, "TELECEL_STATUS_FAILED");
      let data: { status?: unknown; id?: unknown; instructions?: unknown; failure?: unknown };
      try {
        data = JSON.parse(res.body) as typeof data;
      } catch {
        throw providerError(res, "TELECEL_STATUS_FAILED");
      }
      return toResult({ ...data, id: typeof data.id === "string" ? data.id : providerReference });
    },
  };
}
