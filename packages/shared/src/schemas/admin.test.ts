import { describe, expect, it } from "vitest";
import { adminPaymentQuerySchema } from "./admin.js";

describe("admin payment filters", () => {
  it("defaults to the first page of 25", () => {
    expect(adminPaymentQuerySchema.parse({})).toMatchObject({ page: 1, take: 25 });
  });

  it("coerces query strings and dates", () => {
    const q = adminPaymentQuerySchema.parse({ page: "3", take: "50", from: "2026-12-01", status: "PAID" });
    expect(q).toMatchObject({ page: 3, take: 50, status: "PAID" });
    expect(q.from).toBeInstanceOf(Date);
  });

  it("refuses unknown statuses, methods and verification values", () => {
    expect(adminPaymentQuerySchema.safeParse({ status: "NOPE" }).success).toBe(false);
    expect(adminPaymentQuerySchema.safeParse({ method: "CARD" }).success).toBe(false);
    expect(adminPaymentQuerySchema.safeParse({ verification: "maybe" }).success).toBe(false);
  });

  it("caps the page size and refuses a backwards date range", () => {
    expect(adminPaymentQuerySchema.safeParse({ take: "500" }).success).toBe(false);
    expect(adminPaymentQuerySchema.safeParse({ from: "2026-12-10", to: "2026-12-01" }).success).toBe(false);
  });
});

describe("admin payment date range", () => {
  it("includes the whole of an end day given without a time", () => {
    const q = adminPaymentQuerySchema.parse({ from: "2026-12-08", to: "2026-12-08" });
    expect(q.to?.toISOString()).toBe("2026-12-08T23:59:59.999Z");
  });
});
