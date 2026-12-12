import { describe, expect, it } from "vitest";
import { US_STATES, formatAddress, normalizeState, normalizeZip, stateName } from "./address.js";
import { addressInputSchema } from "./schemas/index.js";

describe("US states and ZIP codes", () => {
  it("lists 50 states plus DC with unique codes", () => {
    expect(US_STATES).toHaveLength(51);
    expect(new Set(US_STATES.map(([c]) => c)).size).toBe(51);
  });
  it("accepts a code or a name in any case", () => {
    expect(normalizeState("tx")).toBe("TX");
    expect(normalizeState(" Texas ")).toBe("TX");
    expect(normalizeState("new   york")).toBe("NY");
    expect(normalizeState("District of Columbia")).toBe("DC");
    expect(normalizeState("Greater Accra")).toBeNull();
    expect(normalizeState("ZZ")).toBeNull();
    expect(stateName("CA")).toBe("California");
  });
  it("accepts 5-digit and ZIP+4 codes only", () => {
    expect(normalizeZip("78701")).toBe("78701");
    expect(normalizeZip("78701-1234")).toBe("78701-1234");
    expect(normalizeZip("787011234")).toBe("78701-1234");
    expect(normalizeZip("7870")).toBeNull();
    expect(normalizeZip("ABCDE")).toBeNull();
    expect(normalizeZip("")).toBeNull();
  });
  it("prints an address the American way, tolerating older rows without a ZIP", () => {
    expect(formatAddress({ line1: "12 Main St", line2: "Apt 4", city: "Austin", region: "TX", postalCode: "78701" })).toBe("12 Main St, Apt 4, Austin, TX 78701");
    expect(formatAddress({ line1: "12 Main St", city: "Austin", region: "TX", postalCode: null })).toBe("12 Main St, Austin, TX");
  });
});

describe("addressInputSchema", () => {
  const ok = { name: "Sam Lee", phone: "(555) 234-5678", line1: "12 Main St", city: "Austin", region: "texas", postalCode: "78701" };
  it("tidies the state and ZIP", () => {
    const r = addressInputSchema.parse(ok);
    expect(r.region).toBe("TX");
    expect(r.postalCode).toBe("78701");
  });
  it("refuses a missing or non-US state and a bad ZIP", () => {
    expect(addressInputSchema.safeParse({ ...ok, region: "Ashanti" }).success).toBe(false);
    expect(addressInputSchema.safeParse({ ...ok, postalCode: "1234" }).success).toBe(false);
    expect(addressInputSchema.safeParse({ ...ok, postalCode: undefined }).success).toBe(false);
    expect(addressInputSchema.safeParse({ ...ok, phone: "0241234567" }).success).toBe(false);
  });
});
