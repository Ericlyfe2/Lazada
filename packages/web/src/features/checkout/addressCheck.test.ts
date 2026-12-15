import { describe, expect, it } from "vitest";
import { addressComplete, addressProblems, fromSaved } from "./addressCheck";

const good = { name: "Ama Mensah", phone: "(512) 555-0142", line1: "1 Congress Ave", line2: null, city: "Austin", region: "TX", postalCode: "78701" };

describe("delivery address check", () => {
  it("accepts a full US address", () => {
    expect(addressProblems(fromSaved(good))).toEqual([]);
    expect(addressComplete(fromSaved({ ...good, region: "Texas", postalCode: "78701-1234" }))).toBe(true);
  });
  it("names every missing or wrong part, so the shopper knows what to fix", () => {
    expect(addressProblems(fromSaved({ ...good, region: "", postalCode: null }))).toEqual(["State", "ZIP code"]);
    expect(addressProblems(fromSaved({ name: "", phone: "", line1: "", line2: null, city: "", region: "", postalCode: "" }))).toEqual(["Recipient name", "A US phone number", "Street address", "City", "State", "ZIP code"]);
  });
  it("finds the old Ghana-era address that used to block checkout without a word", () => {
    const old = { name: "Kofi Mensah", phone: "0244123456", line1: "12 Ring Rd", line2: null, city: "Accra", region: "Greater Accra", postalCode: null };
    expect(addressProblems(fromSaved(old))).toEqual(["A US phone number", "State", "ZIP code"]);
  });
});
