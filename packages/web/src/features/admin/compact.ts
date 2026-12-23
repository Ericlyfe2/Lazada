import type { AdminProduct, PaymentsSummary, ProviderHealth } from "@lazaada/shared";

/** Products per page on a phone, where each one is a card rather than a table row. */
export const PHONE_PRODUCTS_PER_PAGE = 12;

/** Same line as the overview's "Low stock (5 or less)". */
export const LOW_STOCK = 5;

export type Tone = "good" | "warn" | "bad" | "muted";

export function stockState(stock: number): { label: string; tone: Tone } {
  if (stock <= 0) return { label: "Out of stock", tone: "bad" };
  if (stock <= LOW_STOCK) return { label: `Low stock: ${stock}`, tone: "warn" };
  return { label: `${stock} in stock`, tone: "muted" };
}

export function statusTone(status: AdminProduct["status"]): Tone {
  return status === "ACTIVE" ? "good" : status === "DRAFT" ? "warn" : "muted";
}

/**
 * Which product card is open. `chosen` is undefined until staff tap one: then a list of exactly one product (a search
 * that found it) opens by itself, and anything else starts closed. Once chosen (an id, or null for "close"), that wins.
 */
export function openProductId(items: Pick<AdminProduct, "id">[], chosen: string | null | undefined): string | null {
  if (chosen !== undefined) return items.some((p) => p.id === chosen) ? chosen : null;
  return items.length === 1 ? items[0]!.id : null;
}

/**
 * Providers grouped for the folded phone view. "Off" (set up, yet not offered: a check failed or a rate went stale)
 * needs attention; "not set up" is a choice. Attention first, then the working ones, then the rest, each in server order.
 */
export function providerSummary(providers: ProviderHealth[]) {
  const off = providers.filter((p) => p.configured && !p.available);
  const available = providers.filter((p) => p.available);
  const notSetUp = providers.filter((p) => !p.configured && !p.available);
  const parts = [
    `${available.length} available`,
    off.length ? `${off.length} need${off.length === 1 ? "s" : ""} attention` : "",
    notSetUp.length ? `${notSetUp.length} not set up` : "",
  ].filter(Boolean);
  return { ordered: [...off, ...available, ...notSetUp], needsAttention: off.length > 0, text: parts.join(" · ") };
}

/** Providers that had at least one attempt in the period; the rest are rows of zeros. */
export function activeProviders(rows: PaymentsSummary["byProvider"]): PaymentsSummary["byProvider"] {
  return rows.filter((p) => p.attempts > 0);
}

/** A long read-only list on a phone: its first `limit` rows, and how many more "Show all" would add. */
export function phoneSlice<T>(items: readonly T[], limit: number): { shown: T[]; hidden: number } {
  const shown = items.slice(0, limit);
  return { shown, hidden: items.length - shown.length };
}
