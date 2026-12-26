import { useEffect, useRef, type CSSProperties } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation } from "react-router";
import { can, ROLE_LABELS, type AdminPermission, type AdminRole } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import { EmptyState } from "../../components/ui/States";
import { Icon, type IconName } from "../../components/ui/Icon";
import { useBack } from "../../lib/useBack";
import { AdminBackdrop } from "./AdminBackdrop";
import { NotificationBell } from "../../components/support/NotificationBell";

type Section = [to: string, label: string, permission: AdminPermission, icon: IconName];
const GROUPS: [title: string, sections: Section[]][] = [
  ["Dashboard", [["overview", "Overview", "overview:view", "grid"], ["activity", "Activity", "activity:view", "activity"]]],
  ["Marketplace", [["sellers", "Sellers", "shops:view", "store"], ["products", "Products", "products:view", "box"], ["categories", "Categories", "products:view", "tag"]]],
  ["Sales", [["orders", "Orders", "orders:view", "box"], ["deliveries", "Deliveries", "orders:view", "truck"]]],
  ["Money", [["payments", "Payments", "payments:view", "pay"], ["invoices", "Invoices", "payments:view", "list"], ["finance", "Finance", "finance:view", "chart"], ["payouts", "Payouts", "payouts:view", "wallet"], ["vouchers", "Vouchers", "vouchers:view", "ticket"], ["fx", "FX rates", "finance:view", "globe"]]],
  ["People", [["users", "User Management & Security", "customers:view", "users"]]],
  ["Support", [["support", "Customer Support Centre", "support:manage", "headset"], ["support/settings", "Support settings", "support:manage", "gear"], ["communications", "Communications", "support:manage", "bell"]]],
  ["Sourcing", [
    ["sourcing", "Sourcing overview", "sourcing:view", "layers"], ["sourcing/suppliers", "Suppliers", "sourcing:view", "store"], ["sourcing/catalogue", "Catalogue and imports", "sourcing:view", "list"],
    ["sourcing/review", "Mapping and duplicates", "sourcing:view", "link"], ["sourcing/pricing", "Pricing and rates", "sourcing:view", "coin"], ["sourcing/stock", "Stock sync", "sourcing:view", "refresh"],
    ["sourcing/orders", "Supplier orders", "sourcing:view", "truck"], ["sourcing/jobs", "Jobs and logs", "sourcing:view", "activity"], ["sourcing/settings", "Sourcing settings", "sourcing:view", "gear"],
  ]],
];
const SECTIONS = GROUPS.flatMap(([, sections]) => sections);
/** The sections that get their own button in the phone's bottom bar. */
const BAR = ["overview", "orders", "products", "sellers"];
const pill = "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill border border-hairline bg-surface t-meta font-semibold transition-colors hover:border-pink/50 hover:bg-pink-soft hover:text-pink";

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
              {visible.map(([to, label, , icon], i) => (
                <li key={to} className="admin-nav-item" style={{ "--i": i } as CSSProperties}>
                  <NavLink to={`/admin/${to}`} end={to === "sourcing" || to === "support"} onClick={onPick} className={({ isActive }) => `admin-nav-link t-body flex items-center gap-2 rounded-card px-3 py-2 md:py-1.5 ${isActive ? "is-active font-semibold text-pink" : "text-ink-600"}`}><Icon name={icon} size={16} className="shrink-0" />{label}</NavLink>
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
  // a shop's or an invoice's own page goes back to its list; every other page goes back to the overview
  const detail = /^\/admin\/(sellers|invoices)\/./.exec(pathname)?.[1];
  const back = useBack(detail ? `/admin/${detail}` : "/admin/overview");
  const close = () => drawer.current?.close();
  // an open modal would keep blocking the page after the window grows past the drawer
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 48rem)");
    const onChange = () => { if (wide.matches) drawer.current?.close(); };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);
  // the phone's row of section buttons scrolls sideways; keep the open one in view
  const group = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = group.current;
    const open = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (row && open) row.scrollLeft = open.offsetLeft - (row.clientWidth - open.offsetWidth) / 2;
  }, [pathname, ready, user?.adminRole]);
  if (!ready) return null;
  if (!user) return <Navigate to="/login?next=/admin" replace />;
  if (!user.isAdmin) return <EmptyState title="Admins only." action={{ label: "Go home", to: "/" }} />;

  const path = pathname.replace(/^\/admin\/?/, "");
  const section = path.split("/")[0] ?? "";
  // sourcing pages have two parts ("sourcing/stock"); a shop's page belongs to "sellers", an invoice's to "invoices"
  const current = SECTIONS.find(([to]) => to === path) ?? SECTIONS.find(([to]) => to === section);
  // The API refuses these too; this only avoids showing an empty screen and a failed request.
  // The message sits inside the admin shell, so the menu is still there to pick somewhere else.
  const blocked = Boolean(current && !can(user.adminRole, current[2]));

  const open = SECTIONS.filter(([, , permission]) => can(user.adminRole, permission));
  const at = open.findIndex(([to]) => to === current?.[0]);
  const before = at > 0 ? open[at - 1] : undefined;
  const after = at >= 0 ? open[at + 1] : undefined;
  const siblings = GROUPS.find(([, sections]) => sections.some(([to]) => to === current?.[0]))?.[1].filter(([, , permission]) => can(user.adminRole, permission)) ?? [];
  const bar = open.filter(([to]) => BAR.includes(to));

  return (
    <div className="admin-ui pb-20 md:pb-4">
      <AdminBackdrop />
      <div className="relative z-10 md:flex md:items-start">
      <aside className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-48 shrink-0 lg:w-56 overflow-y-auto border-r border-hairline bg-surface/90 md:block">
        <Sections role={user.adminRole} />
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 border-b border-hairline bg-surface/90 backdrop-blur md:top-14">
          <div className="flex items-center gap-2 px-3 py-2 md:gap-3">
            <button type="button" aria-label="Admin menu" onClick={() => drawer.current?.showModal()} className="-m-2 p-2 md:hidden">
              <Icon name="menu" />
            </button>
            <button type="button" aria-label="Go back" onClick={back} className={`${pill} h-8 pl-2 pr-3 text-ink-900 max-md:w-8 max-md:justify-center max-md:p-0`}>
              <Icon name="back" size={16} />
              <span className="max-md:hidden">Back</span>
            </button>
            <h1 className="t-display">Admin</h1>
            <span className="ml-auto md:order-last"><NotificationBell staff /></span>
            <p className="admin-crumb t-meta min-w-0 truncate text-ink-600">
              {detail === "sellers" ? "Sellers · Shop details" : detail ? "Invoices · Invoice" : current?.[1]}
              {/* the phone has no room for both, and the page name matters more there */}
              <span className={current ? "max-sm:hidden" : ""}>{current ? " · " : ""}{user.adminRole ? ROLE_LABELS[user.adminRole] : "No staff role"}</span>
            </p>
            <Link to="/" aria-label="Back to the shop" className={`${pill} ml-auto h-8 px-3 text-ink-900`}>
              <Icon name="store" size={16} />
              <span className="max-sm:hidden">View shop</span>
            </Link>
          </div>
          {siblings.length > 1 ? (
            <nav ref={group} aria-label="In this group" className="no-scrollbar relative flex gap-1.5 overflow-x-auto px-3 pb-2">
              {siblings.map(([to, label, , icon]) => (
                <NavLink key={to} to={`/admin/${to}`} end={to === "sourcing"} className={({ isActive }) => `${pill} px-3 py-1.5 ${isActive ? "!border-pink !bg-pink !text-white" : "text-ink-600"}`}>
                  <Icon name={icon} size={14} />
                  {label}
                </NavLink>
              ))}
            </nav>
          ) : null}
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
        <nav aria-label="Previous and next section" className="mt-2 flex items-center justify-between gap-2 px-2 md:px-4">
          {before ? (
            <Link to={`/admin/${before[0]}`} className={`${pill} min-w-0 !shrink py-2 pl-2 pr-3 text-ink-900`}>
              <Icon name="back" size={16} className="shrink-0" />
              <span className="truncate">{before[1]}</span>
            </Link>
          ) : <span />}
          <button type="button" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} className={`${pill} px-3 py-2 text-ink-900`}>
            <Icon name="up" size={14} />
            Top
          </button>
          {after ? (
            <Link to={`/admin/${after[0]}`} className={`${pill} min-w-0 !shrink !border-pink !bg-pink py-2 pl-3 pr-2 !text-white`}>
              <span className="truncate">{after[1]}</span>
              <Icon name="next" size={16} className="shrink-0" />
            </Link>
          ) : <span />}
        </nav>
      </div>
      </div>
      {/* thumb-reach buttons on a phone */}
      <nav aria-label="Admin shortcuts" className="fixed bottom-0 left-1/2 z-40 flex h-14 w-full max-w-[430px] -translate-x-1/2 border-t border-hairline bg-surface md:hidden">
        {bar.map(([to, label, , icon]) => (
          <NavLink key={to} to={`/admin/${to}`} className={({ isActive }) => `flex flex-1 flex-col items-center justify-center gap-0.5 t-meta ${isActive ? "font-semibold text-pink" : "text-ink-600"}`}>
            <Icon name={icon} size={22} />
            {label}
          </NavLink>
        ))}
        <button type="button" onClick={() => drawer.current?.showModal()} className="flex flex-1 flex-col items-center justify-center gap-0.5 t-meta text-ink-600">
          <Icon name="list" size={22} />
          All pages
        </button>
      </nav>
      {/* a native modal: focus stays inside and Escape closes it */}
      <dialog ref={drawer} aria-label="Admin menu" onClick={(e) => { if (e.target === e.currentTarget) close(); }}
        className="m-0 h-full max-h-none w-64 max-w-[80vw] overflow-y-auto bg-surface p-0 backdrop:bg-black/40 motion-safe:open:animate-[drawer-in_180ms_ease-out]">
        <div className="flex items-center justify-between border-b border-hairline px-3 py-2">
          <Link to="/" onClick={close} className={`${pill} h-8 px-3 text-ink-900`}>
            <Icon name="store" size={16} />
            View shop
          </Link>
          <button type="button" aria-label="Close menu" onClick={close} className={`${pill} h-8 w-8 justify-center text-ink-900`}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <Sections role={user.adminRole} onPick={close} />
      </dialog>
    </div>
  );
}
