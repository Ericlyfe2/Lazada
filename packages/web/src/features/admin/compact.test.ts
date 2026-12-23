import { describe, expect, it } from "vitest";
import type { ProviderHealth } from "@lazaada/shared";
import { activeProviders, openProductId, phoneSlice, providerSummary, stockState, statusTone } from "./compact";

const provider = (label: string, configured: boolean, available: boolean): ProviderHealth =>
  ({ provider: label.toUpperCase(), label, configured, available, detail: "", checkedAt: "" }) as ProviderHealth;

describe("stock wording", () => {
  it("calls 0 out of stock, 1 to 5 low, and more a plain count", () => {
    expect(stockState(0)).toEqual({ label: "Out of stock", tone: "bad" });
    expect(stockState(-1).tone).toBe("bad");
    expect(stockState(1)).toEqual({ label: "Low stock: 1", tone: "warn" });
    expect(stockState(5)).toEqual({ label: "Low stock: 5", tone: "warn" });
    expect(stockState(6)).toEqual({ label: "6 in stock", tone: "muted" });
  });
  it("colours a status", () => {
    expect([statusTone("ACTIVE"), statusTone("DRAFT"), statusTone("ARCHIVED")]).toEqual(["good", "warn", "muted"]);
  });
});

describe("which product card is open", () => {
  const one = [{ id: "a" }];
  const two = [{ id: "a" }, { id: "b" }];
  it("opens a lone search result by itself and nothing in a longer list", () => {
    expect(openProductId(one, undefined)).toBe("a");
    expect(openProductId(two, undefined)).toBeNull();
    expect(openProductId([], undefined)).toBeNull();
  });
  it("follows the tap, including closing a lone result", () => {
    expect(openProductId(two, "b")).toBe("b");
    expect(openProductId(one, null)).toBeNull();
  });
  it("closes a card that is no longer on the page", () => {
    expect(openProductId(two, "gone")).toBeNull();
  });
});

describe("provider summary", () => {
  it("puts set-up-but-off first and says it needs attention", () => {
    const s = providerSummary([provider("Mtn", false, false), provider("Stripe", true, true), provider("Paystack", true, false), provider("Paypal", true, true)]);
    expect(s.ordered.map((p) => p.label)).toEqual(["Paystack", "Stripe", "Paypal", "Mtn"]);
    expect(s.needsAttention).toBe(true);
    expect(s.text).toBe("2 available · 1 needs attention · 1 not set up");
  });
  it("needs no attention when everything off is simply not set up", () => {
    const s = providerSummary([provider("Mtn", false, false), provider("Telecel", false, false)]);
    expect(s.needsAttention).toBe(false);
    expect(s.text).toBe("0 available · 2 not set up");
  });
  it("uses the plural for several", () => {
    expect(providerSummary([provider("A", true, false), provider("B", true, false)]).text).toBe("0 available · 2 need attention");
  });
});

describe("active providers", () => {
  it("drops rows with no attempts", () => {
    const row = (provider: string, attempts: number) => ({ provider, label: provider, attempts, succeeded: 0, failed: 0, expired: 0, pending: 0, collected: "0.00" });
    expect(activeProviders([row("A", 0), row("B", 2), row("C", 0)] as never).map((r) => r.label)).toEqual(["B"]);
  });
});

describe("phoneSlice", () => {
  it("keeps the first rows and counts the rest", () => {
    expect(phoneSlice(["a", "b", "c", "d"], 2)).toEqual({ shown: ["a", "b"], hidden: 2 });
    expect(phoneSlice(["a"], 10)).toEqual({ shown: ["a"], hidden: 0 });
    expect(phoneSlice([], 3)).toEqual({ shown: [], hidden: 0 });
  });
});
