import type { QueryClient } from "@tanstack/react-query";

/** Answers that are the same for every visitor. Anything not named here is treated as private, so a new list is safe by default. */
const PUBLIC = new Set(["feed", "product", "related", "home", "storefront", "mall", "categories", "currencies", "fx", "payment-methods", "best-sellers"]);

/**
 * Called whenever the person using this browser changes: sign-in, sign-out or an expired session. Whatever the last person's
 * account put in memory is dropped, requests still running for them are cancelled, and what is on screen is asked for again.
 */
export function forgetPrivateData(qc: QueryClient): Promise<void> {
  return qc.resetQueries({ predicate: (q) => !PUBLIC.has(String(q.queryKey[0])) });
}
