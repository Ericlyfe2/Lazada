import { minorToDecimalString } from "@lazaada/shared";
import type { MtnConfig } from "../config.js";
import { ProviderError, providerError, type HttpFn, type ProviderClient, type ProviderResult, type RequestToPay } from "./types.js";

/**
 * MTN Mobile Money Collections API (Ghana).
 *
 * The official API is documented at momodeveloper.mtn.com. Sandbox and production share a host and
 * differ by the `X-Target-Environment` header. A collection is:
 *   1. POST /collection/token         (Basic apiUser:apiKey + subscription key) -> access_token
 *   2. POST /collection/v1_0/requesttopay (X-Reference-Id, bearer token) -> 202 Accepted
 *   3. GET  /collection/v1_0/requesttopay/{referenceId} -> PENDING|SUCCESSFUL|FAILED
 * The callback is NOT signed, so it is only ever a hint to re-run step 3.
 */
export function createMtnClient(cfg: MtnConfig, http: HttpFn): ProviderClient {
  let token: { value: string; expiresAt: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt > Date.now() + 30_000) return token.value;
    const res = await http(`${cfg.baseUrl}/collection/token/`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.apiUser}:${cfg.apiKey}`).toString("base64")}`,
        "Ocp-Apim-Subscription-Key": cfg.subscriptionKey,
      },
    });
    if (res.status < 200 || res.status >= 300) throw providerError(res, "MTN_AUTH_FAILED");
    let body: { access_token?: unknown; expires_in?: unknown };
    try {
      body = JSON.parse(res.body) as typeof body;
    } catch {
      throw providerError(res, "MTN_AUTH_FAILED");
    }
    if (typeof body.access_token !== "string" || body.access_token.length === 0) {
      throw providerError(res, "MTN_AUTH_FAILED");
    }
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
    token = { value: body.access_token, expiresAt: Date.now() + expiresIn * 1000 };
    return token.value;
  }

  const authHeaders = (bearer: string): Record<string, string> => ({
    Authorization: `Bearer ${bearer}`,
    "X-Target-Environment": cfg.targetEnv,
    "Ocp-Apim-Subscription-Key": cfg.subscriptionKey,
  });

  function toResult(data: { status?: unknown; financialTransactionId?: unknown; reason?: unknown }, reference: string): ProviderResult {
    const status = typeof data.status === "string" ? data.status.toUpperCase() : "";
    const providerReference = typeof data.financialTransactionId === "string" ? data.financialTransactionId : reference;
    if (status === "SUCCESSFUL") {
      return { status: "SUCCEEDED", providerReference, failure: null, instructions: null, detail: { providerStatus: status } };
    }
    if (status === "FAILED" || status === "REJECTED" || status === "TIMEOUT") {
      const reason =
        typeof data.reason === "string"
          ? data.reason
          : typeof data.reason === "object" && data.reason !== null && "message" in data.reason
            ? String((data.reason as { message?: unknown }).message)
            : status;
      return { status: "FAILED", providerReference, failure: { code: "MTN_FAILED", message: reason }, instructions: null, detail: { providerStatus: status } };
    }
    return { status: "PENDING", providerReference, failure: null, instructions: "Approve the MTN MoMo prompt on your phone.", detail: { providerStatus: status || "PENDING" } };
  }

  return {
    provider: "MTN_MOMO",
    async requestToPay(input: RequestToPay): Promise<ProviderResult> {
      const bearer = await accessToken();
      const headers: Record<string, string> = {
        ...authHeaders(bearer),
        "X-Reference-Id": input.referenceId,
        "Content-Type": "application/json",
      };
      if (cfg.callbackUrl) headers["X-Callback-Url"] = cfg.callbackUrl;
      let res;
      try {
        res = await http(`${cfg.baseUrl}/collection/v1_0/requesttopay`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            amount: minorToDecimalString(input.amountMinor, 2),
            currency: "GHS",
            externalId: input.internalReference,
            payer: { partyIdType: "MSISDN", partyId: input.phone },
            payerMessage: input.description,
            payeeNote: "Thank you for shopping on Lazaada",
          }),
        });
      } catch {
        // The request may have reached MTN even though no answer came back, so this is not a failure.
        throw new ProviderError("MTN_REQUEST_UNCONFIRMED", "MTN did not confirm the request in time", true, null, true);
      }
      // A gateway timeout has the same meaning: MTN may still have sent the prompt.
      if (res.status === 504) throw new ProviderError("MTN_REQUEST_UNCONFIRMED", "MTN did not confirm the request in time", true, 504, true);
      // 202 Accepted is the documented success response; anything else is a refusal.
      if (res.status !== 202) throw providerError(res, "MTN_REQUEST_FAILED");
      return {
        status: "PENDING",
        providerReference: input.referenceId,
        failure: null,
        instructions: "Approve the MTN MoMo prompt on your phone.",
        detail: { accepted: true },
      };
    },
    async status(providerReference: string): Promise<ProviderResult> {
      const bearer = await accessToken();
      const res = await http(`${cfg.baseUrl}/collection/v1_0/requesttopay/${encodeURIComponent(providerReference)}`, {
        method: "GET",
        headers: authHeaders(bearer),
      });
      if (res.status === 404) {
        return { status: "FAILED", providerReference, failure: { code: "MTN_NOT_FOUND", message: "The provider has no record of this payment" }, instructions: null };
      }
      if (res.status < 200 || res.status >= 300) throw providerError(res, "MTN_STATUS_FAILED");
      let data: { status?: unknown; financialTransactionId?: unknown; reason?: unknown };
      try {
        data = JSON.parse(res.body) as typeof data;
      } catch {
        throw providerError(res, "MTN_STATUS_FAILED");
      }
      return toResult(data, providerReference);
    },
  };
}
