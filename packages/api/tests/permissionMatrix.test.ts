import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_ROLES, can, type AdminPermission, type AdminRole } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

// Every admin route is called by every kind of caller. The expected answer comes from the permission
// table, not from the route code, so a route that forgets its check (or asks for the wrong one) fails here.
const app = createApp();
const stamp = Date.now();
const unknown = randomUUID();

type Verb = "get" | "post" | "patch" | "put" | "delete";
// Bodies are deliberately empty or unknown ids: a permitted caller is stopped by validation or a 404,
// so this test never changes real data.
/** `also`: another answer an allowed caller may get from that route (e.g. 409 when a channel is switched off). */
const ROUTES: { verb: Verb; path: string; needs: AdminPermission; also?: number }[] = [
  { verb: "get", path: "/overview", needs: "overview:view" },
  { verb: "get", path: "/products", needs: "products:view" },
  { verb: "get", path: "/products/sellers", needs: "products:view" },
  { verb: "post", path: "/products", needs: "products:manage" },
  { verb: "patch", path: `/products/${unknown}`, needs: "products:manage" },
  { verb: "get", path: `/products/${unknown}/pricing`, needs: "products:manage" },
  { verb: "put", path: `/products/${unknown}/pricing`, needs: "products:manage" },
  { verb: "post", path: `/products/${unknown}/pricing/verify`, needs: "products:manage" },
  { verb: "put", path: `/products/${unknown}/image`, needs: "products:manage" },
  { verb: "post", path: `/products/${unknown}/uploads`, needs: "products:manage" },
  { verb: "get", path: "/categories", needs: "products:view" },
  { verb: "post", path: "/categories", needs: "products:manage" },
  { verb: "patch", path: `/categories/${unknown}`, needs: "products:manage" },
  { verb: "delete", path: `/categories/${unknown}`, needs: "products:manage" },
  { verb: "get", path: "/sellers", needs: "shops:view" },
  { verb: "get", path: `/sellers/${unknown}`, needs: "shops:view" },
  { verb: "post", path: "/sellers", needs: "shops:manage" },
  { verb: "patch", path: `/sellers/${unknown}`, needs: "shops:manage" },
  { verb: "get", path: "/fx-rates", needs: "finance:view" },
  { verb: "post", path: "/fx-rates", needs: "settings:manage" },
  { verb: "get", path: "/orders", needs: "orders:view" },
  { verb: "patch", path: `/shipments/${unknown}`, needs: "orders:manage" },
  { verb: "get", path: "/couriers", needs: "orders:view" },
  { verb: "post", path: "/couriers", needs: "orders:manage" },
  { verb: "patch", path: `/couriers/${unknown}`, needs: "orders:manage" },
  { verb: "get", path: "/deliveries", needs: "orders:view" },
  { verb: "put", path: `/shipments/${unknown}/delivery`, needs: "orders:manage" },
  { verb: "post", path: `/deliveries/${unknown}/status`, needs: "orders:manage" },
  { verb: "patch", path: `/orders/${unknown}/payment`, needs: "payments:manage" },
  { verb: "post", path: `/orders/${unknown}/refunds`, needs: "payments:manage" },
  { verb: "get", path: "/users", needs: "customers:view" },
  { verb: "patch", path: `/users/${unknown}`, needs: "admins:manage" },
  { verb: "get", path: "/user-stats", needs: "customers:view" },
  { verb: "get", path: `/users/${unknown}`, needs: "customers:view" },
  { verb: "patch", path: `/users/${unknown}/profile`, needs: "customers:manage" },
  { verb: "patch", path: `/users/${unknown}/status`, needs: "customers:manage" },
  { verb: "post", path: `/users/${unknown}/revoke-sessions`, needs: "customers:manage" },
  { verb: "post", path: `/users/${unknown}/force-password-change`, needs: "customers:manage" },
  { verb: "delete", path: `/users/${unknown}`, needs: "customers:manage" },
  { verb: "post", path: `/users/${unknown}/restore`, needs: "customers:manage" },
  { verb: "post", path: `/users/${unknown}/password-reset`, needs: "customers:manage" },
  { verb: "patch", path: `/users/${unknown}/role`, needs: "admins:manage" },
  { verb: "patch", path: `/users/${unknown}/permissions`, needs: "customers:manage" },
  { verb: "get", path: `/users/${unknown}/note`, needs: "customers:manage" },
  { verb: "put", path: `/users/${unknown}/note`, needs: "customers:manage" },
  { verb: "get", path: `/users/${unknown}/wallet`, needs: "customers:view" },
  { verb: "post", path: `/users/${unknown}/wallet/adjustments`, needs: "wallet:manage" },
  { verb: "post", path: `/users/${unknown}/wallet/requests/${unknown}/decision`, needs: "wallet:manage" },
  { verb: "post", path: `/users/${unknown}/wallet/deposits/${unknown}/decision`, needs: "wallet:manage" },
  { verb: "get", path: `/users/${unknown}/tickets`, needs: "customers:view" },
  { verb: "get", path: `/support/overview`, needs: "support:manage" },
  { verb: "get", path: `/support/conversations`, needs: "support:manage" },
  { verb: "get", path: `/support/conversations/${unknown}`, needs: "support:manage" },
  { verb: "get", path: `/support/conversations/${unknown}/context`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/messages`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/notes`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/attachments`, needs: "support:manage" },
  { verb: "get", path: `/support/conversations/${unknown}/attachments/${unknown}`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/messages/${unknown}/retry`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/read`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/typing`, needs: "support:manage" },
  { verb: "patch", path: `/support/conversations/${unknown}`, needs: "support:manage" },
  { verb: "post", path: `/support/conversations/${unknown}/link`, needs: "support:manage" },
  { verb: "get", path: `/support/agents`, needs: "support:manage" },
  { verb: "get", path: `/support/settings`, needs: "support:manage" },
  { verb: "put", path: `/support/settings`, needs: "support:manage" },
  { verb: "get", path: `/support/replies`, needs: "support:manage" },
  { verb: "post", path: `/support/replies`, needs: "support:manage" },
  { verb: "delete", path: `/support/replies/${unknown}`, needs: "support:manage" },
  { verb: "get", path: `/support/channels`, needs: "support:manage" },
  { verb: "get", path: `/support/deliveries`, needs: "support:manage" },
  { verb: "post", path: `/support/deliveries/run`, needs: "support:manage" },
  { verb: "get", path: `/communications/channels`, needs: "support:manage" },
  { verb: "post", path: `/communications/channels/${unknown}/verify`, needs: "settings:manage" },
  { verb: "put", path: `/communications/channels/${unknown}`, needs: "settings:manage" },
  { verb: "post", path: `/communications/whatsapp/test`, needs: "settings:manage" },
  { verb: "post", path: `/communications/push/test`, needs: "settings:manage", also: 409 },
  { verb: "get", path: `/communications/jobs`, needs: "support:manage" },
  { verb: "post", path: `/communications/jobs/${unknown}/retry`, needs: "settings:manage" },
  { verb: "post", path: `/communications/jobs/${unknown}/cancel`, needs: "settings:manage" },
  { verb: "get", path: `/communications/runs`, needs: "support:manage" },
  { verb: "post", path: `/communications/runs`, needs: "settings:manage" },
  { verb: "get", path: "/activity", needs: "activity:view" },
  { verb: "get", path: "/payouts", needs: "payouts:view" },
  { verb: "post", path: "/payouts", needs: "payouts:manage" },
  { verb: "get", path: "/finance", needs: "finance:view" },
  { verb: "get", path: "/vouchers", needs: "vouchers:view" },
  { verb: "post", path: "/vouchers", needs: "vouchers:manage" },
  { verb: "patch", path: `/vouchers/${unknown}`, needs: "vouchers:manage" },
  { verb: "put", path: "/commission", needs: "finance:manage" },
  { verb: "put", path: `/commission/sellers/${unknown}`, needs: "finance:manage" },
  { verb: "get", path: "/payments", needs: "payments:view" },
  { verb: "get", path: "/invoices", needs: "payments:view" },
  { verb: "get", path: "/invoices/export.csv", needs: "payments:view" },
  { verb: "get", path: `/invoices/${unknown}`, needs: "payments:view" },
  { verb: "get", path: `/payments/${unknown}`, needs: "payments:view" },
  { verb: "get", path: "/payments/attempts", needs: "payments:view" },
  { verb: "get", path: "/payments/providers", needs: "payments:view" },
  { verb: "get", path: "/payments/zazapay", needs: "payments:view" },
  { verb: "get", path: "/payments/flashcoin", needs: "payments:view" },
  { verb: "post", path: "/payments/flashcoin/health-check", needs: "payments:manage" },
  { verb: "get", path: "/payments/summary", needs: "payments:view" },
  { verb: "get", path: "/payments/reconciliation", needs: "payments:view" },
  { verb: "get", path: "/payments/export.csv", needs: "payments:view" },
  { verb: "get", path: `/payments/attempts/${unknown}`, needs: "payments:view" },
  { verb: "post", path: `/payments/attempts/${unknown}/reconcile`, needs: "payments:manage" },
  { verb: "get", path: `/sourcing/overview`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/catalogue.csv`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/audit`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/integrations`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/suppliers`, needs: "sourcing:view" },
  { verb: "post", path: `/sourcing/suppliers`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/suppliers/${unknown}`, needs: "sourcing:view" },
  { verb: "patch", path: `/sourcing/suppliers/${unknown}`, needs: "sourcing:manage" },
  { verb: "put", path: `/sourcing/suppliers/${unknown}/credentials`, needs: "sourcing:manage" },
  { verb: "put", path: `/sourcing/suppliers/${unknown}/feed-file`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/suppliers/${unknown}/feed-file`, needs: "sourcing:view" },
  { verb: "delete", path: `/sourcing/suppliers/${unknown}/feed-file`, needs: "sourcing:manage" },
  { verb: "delete", path: `/sourcing/suppliers/${unknown}/credentials`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/suppliers/${unknown}/test`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/suppliers/${unknown}/verification`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/suppliers/${unknown}/pause`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/suppliers/${unknown}/resume`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/suppliers/${unknown}/disconnect`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/performance`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/products`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/products/${unknown}`, needs: "sourcing:view" },
  { verb: "post", path: `/sourcing/products/${unknown}/import`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/products/import-batch`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/products/import-matching`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/products/${unknown}/action`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/products/${unknown}/publish`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/category-map`, needs: "sourcing:view" },
  { verb: "put", path: `/sourcing/category-map`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/duplicates`, needs: "sourcing:view" },
  { verb: "post", path: `/sourcing/duplicates/${unknown}/merge`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/duplicates/${unknown}/separate`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/settings`, needs: "sourcing:view" },
  { verb: "put", path: `/sourcing/settings`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/fx`, needs: "sourcing:view" },
  { verb: "put", path: `/sourcing/fx`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/pricing/preview`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/inventory`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/jobs`, needs: "sourcing:view" },
  { verb: "post", path: `/sourcing/suppliers/${unknown}/jobs`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/jobs/run`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/jobs/${unknown}/cancel`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/jobs/${unknown}/retry`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/events`, needs: "sourcing:view" },
  { verb: "get", path: `/sourcing/orders`, needs: "sourcing:view" },
  { verb: "post", path: `/sourcing/orders/prepare`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/orders/${unknown}/submit`, needs: "sourcing:manage" },
  { verb: "post", path: `/sourcing/orders/${unknown}/sync`, needs: "sourcing:manage" },
  { verb: "patch", path: `/sourcing/orders/${unknown}`, needs: "sourcing:manage" },
  { verb: "get", path: `/sourcing/platform-shop`, needs: "sourcing:view" },
];

const callers = [...ADMIN_ROLES, "CUSTOMER", "SELLER"] as const;
type Caller = (typeof callers)[number];
const email = (c: Caller) => `matrix-${c.toLowerCase().replace(/_/g, "")}-${stamp}@lazaada.test`;
const tokens = {} as Record<Caller, string>;
const ids = {} as Record<Caller, string>;

beforeAll(async () => {
  await Promise.all(callers.map(async (c) => void (tokens[c] = await signUp(email(c)))));
  for (const c of callers) ids[c] = (await request(app).get("/api/v1/me").set("Authorization", `Bearer ${tokens[c]}`).expect(200)).body.id;
  for (const role of ADMIN_ROLES) await prisma.user.update({ where: { id: ids[role] }, data: { isAdmin: true, adminRole: role } });
  await request(app).post("/api/v1/seller/apply").set("Authorization", `Bearer ${tokens.SELLER}`)
    .send({ contactName: "Test Owner", phone: "(555) 234-5678", description: "Test goods", name: `Matrix ${stamp}`, city: "Accra" }).expect(201);
});

afterAll(async () => {
  await prisma.adminAction.deleteMany({ where: { actorId: { in: Object.values(ids) } } });
  await prisma.seller.deleteMany({ where: { ownerId: { in: Object.values(ids) } } });
  await prisma.user.deleteMany({ where: { email: { in: callers.map(email) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

const call = (who: Caller | null, r: (typeof ROUTES)[number]) => {
  const req = request(app)[r.verb](`/api/v1/admin${r.path}`);
  if (who) req.set("Authorization", `Bearer ${tokens[who]}`);
  return r.verb === "get" || r.verb === "delete" ? req : req.send({});
};

describe("admin permission matrix", () => {
  it("covers every route the admin router registers", async () => {
    // a new route added without a row here would be untested; fail loudly instead
    const { adminRouter } = await import("../src/modules/admin/router.js");
    const registered: string[] = [];
    const walk = (stack: unknown[]) => {
      for (const layer of stack as { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: unknown[] } }[]) {
        if (layer.route) for (const m of Object.keys(layer.route.methods)) registered.push(`${m} ${layer.route.path.replace(/:\w+/g, ":id")}`);
        else if (layer.handle?.stack) walk(layer.handle.stack);
      }
    };
    walk((adminRouter as unknown as { stack: unknown[] }).stack);
    const tested = ROUTES.map((r) => `${r.verb} ${r.path.replaceAll(unknown, ":id")}`);
    const paramPath = (p: string) => p.replace(/:\w+/g, ":id");
    expect(registered.length).toBeGreaterThanOrEqual(ROUTES.length);
    expect(registered.map(paramPath).filter((r) => !tested.includes(r))).toEqual([]);
  });

  it("refuses anonymous callers on every route", async () => {
    for (const r of ROUTES) {
      const res = await call(null, r);
      expect(res.status, `${r.verb} ${r.path}`).toBe(401);
    }
  });

  it("cannot even store an admin without a role", async () => {
    await expect(prisma.user.update({ where: { id: ids.CUSTOMER }, data: { isAdmin: true, adminRole: null } })).rejects.toThrow(/users_admin_role_check/);
  });

  it.each(["CUSTOMER", "SELLER"] as const)("gives a %s nothing, on every route", async (who) => {
    for (const r of ROUTES) {
      const res = await call(who, r);
      expect(res.status, `${who} ${r.verb} ${r.path}`).toBe(403);
    }
  });

  it.each(ADMIN_ROLES)("%s may do exactly what the permission table says", async (role: AdminRole) => {
    for (const r of ROUTES) {
      const res = await call(role, r);
      const label = `${role} ${r.verb} ${r.path}`;
      if (can(role, r.needs)) {
        expect([200, 204, 400, 404, ...(r.also ? [r.also] : [])], label).toContain(res.status);
      } else {
        expect(res.status, label).toBe(403);
        expect(res.body.error.code, label).toBe("FORBIDDEN_PERMISSION");
      }
    }
  });
});
