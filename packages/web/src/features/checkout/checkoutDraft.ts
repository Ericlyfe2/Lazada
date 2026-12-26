import type { Address } from "./addressCheck";

/**
 * What the shopper has typed into checkout so far, kept for this browser tab only (sessionStorage), so going
 * back to the cart, pressing the browser's Back button or reloading does not wipe the form.
 * It holds only what the shopper typed: names, a phone number, a delivery address, and which options they picked.
 * No payment details ever go in here (cards and wallets are entered on the provider's own page).
 */
export type CheckoutDraft = {
  step: "customer" | "delivery" | "review" | "pay";
  contact: { name: string; phone: string };
  addr: Address;
  savedId: string;
  method: string;
  payment: string;
  phone: string;
  voucherId: string;
};

const key = (userId: string): string => `laz.checkout-draft.${userId}`;
const STEPS = ["customer", "delivery", "review", "pay"] as const;
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");

const store = (): Storage | null => {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null; // storage blocked: checkout just works without a saved draft
  }
};

/** Whatever was stored is rebuilt field by field, so a damaged or old entry can never break the page. */
export function parseDraft(raw: string | null): CheckoutDraft | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const a = (typeof o.addr === "object" && o.addr !== null ? o.addr : {}) as Record<string, unknown>;
  const c = (typeof o.contact === "object" && o.contact !== null ? o.contact : {}) as Record<string, unknown>;
  const step = STEPS.find((s) => s === o.step) ?? "customer";
  return {
    step,
    contact: { name: text(c.name), phone: text(c.phone, 40) },
    addr: {
      name: text(a.name), phone: text(a.phone, 40), line1: text(a.line1), line2: text(a.line2),
      city: text(a.city), region: text(a.region), postalCode: text(a.postalCode, 20),
    },
    savedId: text(o.savedId, 80) || "new",
    method: text(o.method, 40),
    payment: text(o.payment, 40),
    phone: text(o.phone, 40),
    voucherId: text(o.voucherId, 40),
  };
}

export function loadDraft(userId: string): CheckoutDraft | null {
  try {
    return parseDraft(store()?.getItem(key(userId)) ?? null);
  } catch {
    return null;
  }
}

export function saveDraft(userId: string, draft: CheckoutDraft): void {
  try {
    store()?.setItem(key(userId), JSON.stringify(draft));
  } catch {
    /* full or blocked: the draft is a convenience, never required */
  }
}

export function clearDraft(userId: string): void {
  try {
    store()?.removeItem(key(userId));
  } catch {
    /* nothing to clear */
  }
}
