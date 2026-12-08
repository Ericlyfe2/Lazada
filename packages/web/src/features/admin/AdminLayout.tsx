import { Navigate, NavLink, Outlet, useLocation } from "react-router";
import { can, ROLE_LABELS, type AdminPermission } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState } from "../../components/ui/States";

const TABS: [to: string, label: string, permission: AdminPermission][] = [
  ["overview", "Overview", "overview:view"],
  ["orders", "Orders", "orders:view"],
  ["payments", "Payments", "payments:view"],
  ["finance", "Finance", "finance:view"],
  ["payouts", "Payouts", "payouts:view"],
  ["products", "Products", "products:view"],
  ["categories", "Categories", "products:view"],
  ["sellers", "Sellers", "shops:view"],
  ["users", "Accounts", "customers:view"],
  ["fx", "FX rates", "finance:view"],
  ["activity", "Activity", "activity:view"],
];

export function AdminLayout() {
  const { user, ready } = useAuth();
  const { pathname } = useLocation();
  if (!ready) return null;
  if (!user) return <Navigate to="/login?next=/admin" replace />;
  if (!user.isAdmin) return <EmptyState title="Admins only." action={{ label: "Go home", to: "/" }} />;

  const visible = TABS.filter(([, , permission]) => can(user.adminRole, permission));
  const section = pathname.replace(/^\/admin\/?/, "").split("/")[0] ?? "";
  const current = TABS.find(([to]) => to === section);
  // The API refuses these too; this only avoids showing an empty screen and a failed request.
  if (current && !can(user.adminRole, current[2])) {
    return (
      <EmptyState
        title="Your role cannot open this section."
        body="Ask a super admin if you need access."
        action={{ label: "Back to overview", to: "/admin/overview" }}
      />
    );
  }

  return (
    <div className="pb-4">
      <header className="sticky top-0 z-30 bg-surface md:top-14">
        <div className="flex flex-wrap items-baseline gap-x-3 px-3 pt-3">
          <h1 className="t-display">Admin</h1>
          <p className="t-meta text-ink-600">{user.adminRole ? ROLE_LABELS[user.adminRole] : "No staff role"}</p>
        </div>
        <nav aria-label="Admin sections" className="flex flex-wrap gap-x-5 px-3">
          {visible.map(([to, label]) => (
            <NavLink key={to} to={`/admin/${to}`} className={({ isActive }) => `t-body shrink-0 border-b-2 py-2.5 ${isActive ? "border-pink font-semibold text-pink" : "border-transparent text-ink-600"}`}>{label}</NavLink>
          ))}
        </nav>
      </header>
      <div className="space-y-3 p-2">
        <Outlet />
      </div>
    </div>
  );
}
