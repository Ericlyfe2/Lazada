import { useEffect, useRef } from "react";
import { Navigate, NavLink, Outlet, useLocation } from "react-router";
import { can, ROLE_LABELS, type AdminPermission, type AdminRole } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState } from "../../components/ui/States";
import { Icon } from "../../components/ui/Icon";

type Section = [to: string, label: string, permission: AdminPermission];
const GROUPS: [title: string, sections: Section[]][] = [
  ["Overview", [["overview", "Overview", "overview:view"], ["activity", "Activity", "activity:view"]]],
  ["Marketplace", [["sellers", "Sellers", "shops:view"], ["products", "Products", "products:view"], ["categories", "Categories", "products:view"]]],
  ["Sales", [["orders", "Orders", "orders:view"]]],
  ["Money", [["payments", "Payments", "payments:view"], ["finance", "Finance", "finance:view"], ["payouts", "Payouts", "payouts:view"], ["fx", "FX rates", "finance:view"]]],
  ["People", [["users", "Accounts", "customers:view"]]],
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
            <h2 className="t-badge px-2 pb-1 uppercase text-ink-600">{title}</h2>
            <ul>
              {visible.map(([to, label]) => (
                <li key={to}>
                  <NavLink to={`/admin/${to}`} onClick={onPick} className={({ isActive }) => `t-body block rounded-card px-2 py-2 transition-colors md:py-1.5 ${isActive ? "bg-pink-soft font-semibold text-pink" : "text-ink-600 hover:bg-surface-alt"}`}>{label}</NavLink>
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
    <div className="pb-4 md:flex md:items-start">
      <aside className="sticky top-14 hidden max-h-[calc(100vh-3.5rem)] w-48 shrink-0 overflow-y-auto border-r border-hairline bg-surface md:block">
        <Sections role={user.adminRole} />
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-hairline bg-surface px-3 py-2 md:top-14">
          <button type="button" aria-label="Admin menu" onClick={() => drawer.current?.showModal()} className="-m-2 p-2 md:hidden">
            <Icon name="menu" />
          </button>
          <h1 className="t-display">Admin</h1>
          <p className="t-meta text-ink-600">{current ? `${current[1]} · ` : ""}{user.adminRole ? ROLE_LABELS[user.adminRole] : "No staff role"}</p>
        </header>
        <div className="space-y-3 p-2">
          <Outlet />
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
