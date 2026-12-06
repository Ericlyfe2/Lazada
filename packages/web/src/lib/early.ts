import type { CurrencyCode } from "@lazaada/shared";

interface Early {
  currency: CurrencyCode;
  home?: Promise<unknown>;
  feed?: Promise<unknown>;
}
declare global {
  interface Window {
    __early?: Early | undefined;
  }
}

/** One-shot: returns the request index.html started, only if it was made for the same currency. */
export function takeEarly<T>(kind: "home" | "feed", currency: CurrencyCode): Promise<T> | null {
  const early = window.__early;
  const p = early?.[kind];
  if (!early || !p || early.currency !== currency) return null;
  delete early[kind];
  return p as Promise<T>;
}
