import { useEffect, useRef, type CSSProperties } from "react";
import { Navigate, NavLink, Outlet, useLocation } from "react-router";
import { can, ROLE_LABELS, type AdminPermission, type AdminRole } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState } from "../../components/ui/States";
import { Icon } from "../../components/ui/Icon";
import { AdminBackdrop } from "./AdminBackdrop";

type Section = [to: string, label: string, permission: AdminPermission];
const GROUPS: [title: string, sections: Section[]][] = [
  ["Dashboard", [["overview", "Overview", "overview:view"], ["activity", "Activity", "activity:view"]]],
  ["Marketplace", [["sellers", "Sellers", "shops:view"], ["products", "Products", "products:view"], ["categories", "Categories", "products:view"]]],
  ["Sales", [["orders", "Orders", "orders:view"]]],
  ["Money", [["payments", "Payments", "payments:view"], ["finance", "Finance", "finance:view"], ["payouts", "Payouts", "payouts:view"], ["fx", "FX rates", "finance:view"]]],
  ["People", [["users", "User Management & Security", "customers:view"]]],
  ["Sourcing", [
    ["sourcing", "Sourcing overview", "sourcing:view"], ["sourcing/suppliers", "Suppliers", "sourcing:view"], ["sourcing/catalogue", "Catalogue and imports", "sourcing:view"],
    ["sourcing/review", "Mapping and duplicates", "sourcing:view"], ["sourcing/pricing", "Pricing and rates", "sourcing:view"], ["sourcing/stock", "Stock sync", "sourcing:view"],
    ["sourcing/orders", "Supplier orders", "sourcing:view"], ["sourcing/jobs", "Jobs and logs", "sourcing:view"], ["sourcing/settings", "Sourcing settings", "sourcing:view"],
  ]],
];
const SECTIONS = GROUPS.flatMap(([, sections]) => sections);

function Sections({ role, onPick }: { role: AdminRole | null | undefined; onPick?: () => void }) {
  return (
    <nav aria-label="Admin sections" className="space-y-3 p-3">
      {GROUPS.map(([title, sections]) => {
        const visible = sections.filter(([, , permission]) => can(role, permission));
        if (visible.length === 0) return null;
        return (
          <div key={title}>
            <h2 className="t-meta px-2 pb-1 font-semibold text-ink-900">{title}</h2>
            <ul>
              {visible.map(([to, label], i) => (
                <li key={to} className="admin-nav-item" style={{ "--i": i } as CSSProperties}>
                  <NavLink to={`/admin/${to}`} end={to === "sourcing"} onClick={onPick} className={({ isActive }) => `admin-nav-link t-body block rounded-card px-3 py-2 md:py-1.5 ${isActive ? "is-active font-semibold text-pink" : "text-ink-600"}`}>{label}</NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

export function AdminLayout() {
  const { user, ready } = useAuth();
  const { pathname } = useLocation();
  const drawer = useRef<HTMLDialogElement>(null);
  const close = () => drawer.current?.close();
  // an open modal would keep blocking the page after the window grows past the drawer
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 48rem)");
    const onChange = () => { if (wide.matches) drawer.current?.close(); };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);
  if (!ready) return null;
  if (!user) return <Navigate to="/login?next=/admin" replace />;
  if (!user.isAdmin) return <EmptyState title="Admins only." action={{ label: "Go home", to: "/" }} />;

  const section = pathname.replace(/^\/admin\/?/, "").split("/")[0] ?? "";
  const current = SECTIONS.find(([to]) => to === section);
  // The API refuses these too; this only avoids showing an empty screen and a failed request.
  // The message sits inside the admin shell, so the menu is still there to pick somewhere else.
  const blocked = Boolean(current && !can(user.adminRole, current[2]));

  return (
    <div className="admin-ui pb-4">
      <AdminBackdrop />
      <div className="relative z-10 md:flex md:items-start">
      <aside className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-48 shrink-0 lg:w-56 overflow-y-auto border-r border-hairline bg-surface/90 md:block">
        <Sections role={user.adminRole} />
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-hairline bg-surface/90 px-3 py-2 backdrop-blur md:top-14">
          <button type="button" aria-label="Admin menu" onClick={() => drawer.current?.showModal()} className="-m-2 p-2 md:hidden">
            <Icon name="menu" />
          </button>
          <h1 className="t-display">Admin</h1>
          <p className="admin-crumb t-meta text-ink-600">{current ? `${current[1]} · ` : ""}{user.adminRole ? ROLE_LABELS[user.adminRole] : "No staff role"}</p>
        </header>
        <div key={section} className="admin-page admin-rise space-y-3 p-2 md:p-4">
          {blocked ? (
            <EmptyState
              title="Your role cannot open this section."
              body="Ask a super admin if you need access."
              action={{ label: "Back to overview", to: "/admin/overview" }}
            />
          ) : <Outlet />}
        </div>
      </div>
      </div>
      {/* a native modal: focus stays inside and Escape closes it */}
      <dialog ref={drawer} aria-label="Admin menu" onClick={(e) => { if (e.target === e.currentTarget) close(); }}
        className="m-0 h-full max-h-none w-64 max-w-[80vw] overflow-y-auto bg-surface p-0 backdrop:bg-black/40 motion-safe:open:animate-[drawer-in_180ms_ease-out]">
        <Sections role={user.adminRole} onPick={close} />
      </dialog>
    </div>
  );
}
