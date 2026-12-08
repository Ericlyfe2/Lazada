import { Navigate, NavLink, Outlet } from "react-router";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState } from "../../components/ui/States";

const TABS = [["overview", "Overview"], ["orders", "Orders"], ["finance", "Finance"], ["payouts", "Payouts"], ["products", "Products"], ["categories", "Categories"], ["sellers", "Sellers"], ["users", "Accounts"], ["fx", "FX rates"], ["activity", "Activity"]] as const;

export function AdminLayout() {
  const { user, ready } = useAuth();
  if (!ready) return null;
  if (!user) return <Navigate to="/login?next=/admin" replace />;
  if (!user.isAdmin) return <EmptyState title="Admins only." action={{ label: "Go home", to: "/" }} />;
  return (
    <div className="pb-4">
      <header className="sticky top-0 z-30 bg-surface md:top-14">
        <h1 className="t-display px-3 pt-3">Admin</h1>
        <nav aria-label="Admin sections" className="flex flex-wrap gap-x-5 px-3">
          {TABS.map(([to, label]) => (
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
