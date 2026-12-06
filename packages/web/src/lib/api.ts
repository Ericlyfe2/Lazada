import type { CurrencyCode } from "@lazaada/shared";

let currency: CurrencyCode = "GHS";
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

export function setApiCurrency(c: CurrencyCode): void {
  currency = c;
}
export function setAccessToken(t: string | null): void {
  accessToken = t;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const res = await fetch("/api/v1/auth/refresh", { method: "POST", credentials: "include", headers: { "X-Currency": currency } });
      if (!res.ok) return false;
      const body = (await res.json()) as { accessToken: string };
      accessToken = body.accessToken;
      return true;
    } catch {
      return false;
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; retry?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { "X-Currency": currency };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (accessToken) headers["Authorization"] = `Bearer ${accessToken}`;
  const res = await fetch(`/api/v1${path}`, {
    method: init.method ?? "GET",
    headers,
    credentials: "include",
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (res.status === 401 && init.retry !== false && accessToken && !path.startsWith("/auth/")) {
    if (await refresh()) return api<T>(path, { ...init, retry: false });
    accessToken = null;
  }
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? "UNKNOWN", e?.message ?? "Request failed");
  }
  return data as T;
}

export { refresh as refreshSession };
