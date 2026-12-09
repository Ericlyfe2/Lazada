import { NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { ScrollReveal } from "../components/ui/ScrollReveal";
import { Icon, type IconName } from "../components/ui/Icon";
import { useCart } from "../lib/hooks";

const TABS: { to: string; label: string; icon: IconName }[] = [
  { to: "/", label: "Home", icon: "home" },
  { to: "/mall", label: "Mall", icon: "mall" },
  { to: "/messages", label: "Messages", icon: "chat" },
  { to: "/cart", label: "Cart", icon: "cart" },
  { to: "/account", label: "Account", icon: "user" },
];

export function AppShell() {
  const cart = useCart();
  const count = cart.data?.itemCount ?? 0;
  // the staff screens are wide tables, so on a laptop they get more room than the shop pages
  const staff = useLocation().pathname.startsWith("/admin");
  return (
    <div className={`mx-auto flex min-h-screen w-full max-w-[430px] flex-col bg-surface-alt md:max-w-6xl ${staff ? "lg:max-w-[1360px] 2xl:max-w-[1640px]" : "lg:max-w-7xl"}`}>
      <nav
        aria-label="Main"
        className="fixed bottom-0 left-1/2 z-40 flex h-14 w-full max-w-[430px] -translate-x-1/2 border-t border-hairline bg-surface md:sticky md:top-0 md:left-auto md:order-first md:max-w-none md:translate-x-0 md:border-b md:border-t-0"
      >
        <span className="hidden items-center px-4 t-title font-bold text-pink md:flex">Lazaada</span>
        <ul className="flex flex-1 md:justify-end">
          {TABS.map((t) => (
            <li key={t.to} className="flex-1 md:flex-none">
              <NavLink
                to={t.to}
                end={t.to === "/"}
                className={({ isActive }) =>
                  `relative flex h-14 flex-col items-center justify-center gap-0.5 t-meta md:flex-row md:gap-2 md:px-4 ${isActive ? "font-semibold text-pink" : "text-ink-600"}`
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="relative">
                      <Icon name={t.icon} filled={isActive} />
                      {t.to === "/cart" && count > 0 ? (
                        <span className="t-badge absolute -right-2 -top-1 rounded-full bg-pink px-1 text-white" aria-label={`${count} items in cart`}>{count}</span>
                      ) : null}
                    </span>
                    {t.label}
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <main className="flex-1 pb-14 md:pb-0">
        <Outlet />
      </main>
      <ScrollRestoration />
      <ScrollReveal />
    </div>
  );
}
