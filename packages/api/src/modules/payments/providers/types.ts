import type { PaymentProvider, StripeMethod } from "@lazaada/shared";

export type ProviderStatus = "PENDING" | "SUCCEEDED" | "FAILED";

/** The only shape a provider client may hand back to the service. */
export interface ProviderResult {
  status: ProviderStatus;
  /** The provider's own reference (e.g. MTN financialTransactionId), when it has one. */
  providerReference: string | null;
  failure: { code: string; message: string } | null;
  /** Human instruction shown on the checkout screen. */
  instructions: string | null;
  /** Extra non-secret detail kept for the audit trail. */
  detail?: Record<string, unknown>;
  /** Where the customer finishes paying, when the provider hosts the payment page. */
  redirectUrl?: string | null;
  /**
   * The amount and currency the provider says it collected. When present, a success is only accepted if it matches the
   * attempt exactly; any difference goes to review instead of marking the order paid.
   */
  collected?: { amountMinor: bigint; currency: string };
}

export interface RequestToPay {
  /** Reference we generated; MTN uses it as X-Reference-Id. */
  referenceId: string;
  /** The attempt's human-facing reference, sent as externalId. */
  internalReference: string;
  amountMinor: bigint;
  phone: string;
  description: string;
  /** Hosted-page providers only (Stripe). */
  hosted?: {
    method: StripeMethod;
    successUrl: string;
    cancelUrl: string;
    expiresAt: Date;
    attemptId: string;
    orderId: string;
  };
}

export interface ProviderClient {
  readonly provider: PaymentProvider;
  requestToPay(input: RequestToPay): Promise<ProviderResult>;
  status(providerReference: string): Promise<ProviderResult>;
  /** Closes an open hosted payment so it can no longer be paid. Providers with no such thing leave it out. */
  cancel?(providerReference: string): Promise<void>;
}

export class ProviderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly status: number | null = null,
    /** True when the provider may have received the request: a timeout is not a failure, so the money state is unknown. */
    public readonly unconfirmed = false,
  ) {
    super(message);
  }
}

/** Seconds a provider call may take before we stop waiting. Bounded so a bad value cannot hang or spam. */
export function providerTimeoutMs(): number {
  const n = Number(process.env["PAYMENT_HTTP_TIMEOUT_MS"] ?? "15000");
  return Number.isFinite(n) && n >= 100 && n <= 60_000 ? Math.floor(n) : 15_000;
}

export interface HttpResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
}

export type HttpFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<HttpResponse>;

/** Real transport. Tests point `baseUrl` at a local server instead of replacing this. */
export const httpFetch: HttpFn = async (url, init) => {
  try {
    const res = await fetch(url, {
      method: init.method,
      headers: init.headers,
      signal: AbortSignal.timeout(providerTimeoutMs()),
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
    const body = await res.text();
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { status: res.status, body, headers };
  } catch {
    // No HTTP answer at all (timeout, refused, reset). The message is generic on purpose: the URL carries nothing secret
    // but the raw network error is not something to show a customer.
    throw new ProviderError("PROVIDER_UNREACHABLE", "The payment provider did not respond in time", true, null);
  }
};

/** Reads the provider's error code/message without assuming a fixed body shape. */
export function providerError(res: HttpResponse, fallback: string): ProviderError {
  let code = fallback;
  let message = `Provider responded with HTTP ${res.status}`;
  try {
    const body = JSON.parse(res.body) as Record<string, unknown>;
    const c = body["code"] ?? body["error"] ?? body["reason"];
    const m = body["message"] ?? body["error_description"] ?? body["detail"];
    if (typeof c === "string" && c.length > 0) code = c;
    if (typeof m === "string" && m.length > 0) message = m;
  } catch {
    // non-JSON body: the status line is all we can say
  }
  return new ProviderError(code, message, res.status >= 500 || res.status === 429, res.status);
}
