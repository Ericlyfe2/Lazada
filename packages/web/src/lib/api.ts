import { DEFAULT_DISPLAY_CURRENCY, type CurrencyCode } from "@lazaada/shared";
import { authToken } from "./auth";

let currency: CurrencyCode = DEFAULT_DISPLAY_CURRENCY;
let signedIn = false;

export function setApiCurrency(c: CurrencyCode): void {
  currency = c;
}
/** While true, requests carry a Neon Auth token. */
export function setSignedIn(v: boolean): void {
  signedIn = v;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; file?: Blob; keepalive?: boolean; noToken?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { "X-Currency": currency };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.file) headers["Content-Type"] = "application/octet-stream"; // a whole file, sent as it is rather than wrapped in JSON
  const token = signedIn && !init.noToken ? await authToken().catch(() => null) : null;
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`/api/v1${path}`, {
    method: init.method ?? "GET",
    keepalive: init.keepalive ?? false,
    headers,
    credentials: "include",
    ...(init.file ? { body: init.file } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && signedIn) {
      // The token or Facebook cookie expired mid-session. Drop local state and let the app react.
      setSignedIn(false);
      localStorage.removeItem("hasSession");
      window.dispatchEvent(new Event("lazaada:session-expired"));
    }
    const e = (data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? "UNKNOWN", e?.message ?? "Request failed", e?.details);
  }
  return data as T;
}

/** A file download (for example a CSV export), sent with the same sign-in as every other call. */
export async function apiBlob(path: string): Promise<Blob> {
  const headers: Record<string, string> = { "X-Currency": currency };
  const token = signedIn ? await authToken().catch(() => null) : null;
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`/api/v1${path}`, { headers, credentials: "include" });
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => null);
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? "UNKNOWN", e?.message ?? "Download failed");
  }
  return res.blob();
}
