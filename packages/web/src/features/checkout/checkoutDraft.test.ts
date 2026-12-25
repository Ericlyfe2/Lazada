import { beforeEach, describe, expect, it } from "vitest";
import { clearDraft, loadDraft, parseDraft, saveDraft, type CheckoutDraft } from "./checkoutDraft";

const draft: CheckoutDraft = {
  step: "delivery",
  contact: { name: "Ama Mensah", phone: "16464313060" },
  addr: { name: "Ama Mensah", phone: "16464313060", line1: "1 Congress Ave", line2: "", city: "Austin", region: "TX", postalCode: "78701" },
  savedId: "new",
  method: "standard",
  payment: "cod",
  phone: "",
  voucherId: "3f0e6f0a-6a53-4a5e-9f5d-0d6f2f0c1a11",
};

class MemoryStore {
  private m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
  removeItem = (k: string) => void this.m.delete(k);
}

describe("checkout draft", () => {
  beforeEach(() => {
    (globalThis as unknown as { sessionStorage: MemoryStore }).sessionStorage = new MemoryStore();
  });

  it("keeps what was typed, per shopper", () => {
    saveDraft("u1", draft);
    expect(loadDraft("u1")).toEqual(draft);
    expect(loadDraft("u2")).toBeNull();
  });

  it("is gone once cleared", () => {
    saveDraft("u1", draft);
    clearDraft("u1");
    expect(loadDraft("u1")).toBeNull();
  });

  it("ignores damaged or foreign entries instead of breaking checkout", () => {
    expect(parseDraft("not json")).toBeNull();
    expect(parseDraft("42")).toBeNull();
    expect(parseDraft(null)).toBeNull();
    const odd = parseDraft(JSON.stringify({ step: "confirm", addr: { city: 7, line1: "x" }, savedId: 5 }));
    expect(odd?.step).toBe("customer"); // never restores onto the confirm screen
    expect(odd?.addr.city).toBe("");
    expect(odd?.addr.line1).toBe("x");
    expect(odd?.savedId).toBe("new");
    expect(odd?.voucherId).toBe(""); // a draft saved before there were vouchers
  });
});
