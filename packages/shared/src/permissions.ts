/**
 * Staff roles and what each may do. The API checks these on every admin request; the web app uses
 * the same table only to hide controls it knows will be refused. Hiding is never the security
 * boundary: `requirePermission` re-reads the role from the database for each request.
 */
export const ADMIN_ROLES = [
  "SUPER_ADMIN",
  "SHOP_MANAGER",
  "PRODUCT_MANAGER",
  "ORDER_MANAGER",
  "FINANCE_MANAGER",
  "SUPPORT_AGENT",
  "MARKETING_MANAGER",
] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ROLE_LABELS: Record<AdminRole, string> = {
  SUPER_ADMIN: "Super admin",
  SHOP_MANAGER: "Shop manager",
  PRODUCT_MANAGER: "Product manager",
  ORDER_MANAGER: "Order manager",
  FINANCE_MANAGER: "Finance manager",
  SUPPORT_AGENT: "Support agent",
  MARKETING_MANAGER: "Marketing manager",
};

export const ADMIN_PERMISSIONS = [
  "overview:view",
  "shops:view",
  "shops:manage",
  "products:view",
  "products:manage",
  "sourcing:view",
  "sourcing:manage",
  "orders:view",
  "orders:manage",
  "payments:view",
  "payments:manage",
  "finance:view",
  "finance:manage",
  "payouts:view",
  "payouts:manage",
  "customers:view",
  "customers:manage",
  "wallet:manage",
  "vouchers:view",
  "vouchers:manage",
  "support:manage",
  "settings:manage",
  "admins:manage",
  "activity:view",
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const ALL = ADMIN_PERMISSIONS;

/**
 * Read access is shared widely; each write permission belongs to one team only.
 * "vouchers:manage" gives money away, so only a super admin has it.
 */
export const ROLE_PERMISSIONS: Record<AdminRole, readonly AdminPermission[]> = {
  SUPER_ADMIN: ALL,
  SHOP_MANAGER: ["overview:view", "shops:view", "shops:manage", "products:view", "orders:view", "customers:view"],
  PRODUCT_MANAGER: ["overview:view", "products:view", "products:manage", "sourcing:view", "sourcing:manage", "shops:view", "orders:view"],
  ORDER_MANAGER: ["overview:view", "orders:view", "orders:manage", "products:view", "sourcing:view", "customers:view"],
  FINANCE_MANAGER: [
    "overview:view",
    "orders:view",
    "payments:view",
    "payments:manage",
    "sourcing:view",
    "finance:view",
    "finance:manage",
    "payouts:view",
    "payouts:manage",
    "shops:view",
    "activity:view",
    "vouchers:view",
  ],
  SUPPORT_AGENT: ["overview:view", "orders:view", "shops:view", "products:view", "customers:view", "support:manage"],
  MARKETING_MANAGER: ["overview:view", "products:view", "products:manage", "vouchers:view"],
};

export function can(role: AdminRole | null | undefined, permission: AdminPermission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}
