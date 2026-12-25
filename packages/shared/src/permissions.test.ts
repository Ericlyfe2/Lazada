import { describe, expect, it } from "vitest";
import { ADMIN_PERMISSIONS, ADMIN_ROLES, can, ROLE_PERMISSIONS } from "./permissions.js";

describe("staff permissions", () => {
  it("gives a super admin every permission", () => {
    for (const permission of ADMIN_PERMISSIONS) expect(can("SUPER_ADMIN", permission)).toBe(true);
  });

  it("keeps financial control away from non-finance roles", () => {
    for (const role of ["SHOP_MANAGER", "PRODUCT_MANAGER", "ORDER_MANAGER", "SUPPORT_AGENT", "MARKETING_MANAGER"] as const) {
      expect(can(role, "payouts:manage")).toBe(false);
      expect(can(role, "finance:manage")).toBe(false);
      expect(can(role, "payments:manage")).toBe(false);
    }
    expect(can("FINANCE_MANAGER", "payouts:manage")).toBe(true);
    expect(can("FINANCE_MANAGER", "payments:manage")).toBe(true);
  });

  it("keeps role grants to super admins only", () => {
    for (const role of ADMIN_ROLES) expect(can(role, "admins:manage")).toBe(role === "SUPER_ADMIN");
  });

  it("lets only a super admin give money away with a voucher", () => {
    for (const role of ADMIN_ROLES) expect(can(role, "vouchers:manage")).toBe(role === "SUPER_ADMIN");
    expect(can("FINANCE_MANAGER", "vouchers:view")).toBe(true);
    expect(can("SUPPORT_AGENT", "vouchers:view")).toBe(false);
  });

  it("refuses everything to an account with no role", () => {
    expect(can(null, "overview:view")).toBe(false);
    expect(can(undefined, "overview:view")).toBe(false);
  });

  it("only grants permissions listed for the role", () => {
    for (const role of ADMIN_ROLES) {
      for (const permission of ADMIN_PERMISSIONS) {
        expect(can(role, permission)).toBe(ROLE_PERMISSIONS[role].includes(permission));
      }
    }
  });
});
