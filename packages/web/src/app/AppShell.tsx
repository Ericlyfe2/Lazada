import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { ScrollReveal } from "../components/ui/ScrollReveal";
import { Icon, type IconName } from "../components/ui/Icon";
import { PageNav, SiteFooter, ToTop } from "../components/ui/PageNav";
import { CookieBanner } from "../components/ui/CookieBanner";
import { useCart } from "../lib/hooks";
import { useWishlist } from "../lib/mine";
import { CurrencyNote } from "../components/ui/CurrencySwitcher";
import { SupportWidget } from "../components/support/SupportWidget";
import { NotificationBell } from "../components/support/NotificationBell";

const TABS: { to: string; label: string; icon: IconName }[] = [
  { to: "/", label: "Home", icon: "home" },
  { to: "/categories", label: "Categories", icon: "grid" },
  { to: "/wishlist", label: "Wishlist", icon: "heart" },
  { to: "/cart", label: "Cart", icon: "cart" },
  { to: "/account", label: "Account", icon: "user" },
];

export function AppShell() {
  const cart = useCart();
  const wishlist = useWishlist();
  const badge = (to: string): { n: number; label: string } =>
    to === "/cart" ? { n: cart.data?.itemCount ?? 0, label: "items in cart" } : to === "/wishlist" ? { n: wishlist.count, label: "products saved" } : { n: 0, label: "" };
  const { pathname } = useLocation();
  // the staff screens are wide tables, so on a laptop they get more room than the shop pages
  const staff = pathname.startsWith("/admin");
  // Home has its own header; the staff screens have their own navigation (AdminLayout)
  const pageNav = !staff && pathname !== "/";
  const signingIn = /^\/(login|register|forgot-password|reset-password|verify-email|auth\/)/.test(pathname);
  // Not where a page keeps loading products, since a footer there is never reached, nor on a customer's own pages, which are
  // made of links already. Home is curated and finite (it ends in a shop-by-category block), so it gets the footer.
  const without = /^\/(mall|account|cart|orders$|wishlist|search|c\/)/.test(pathname);
  const footer = !staff && !signingIn && !without && pathname !== "/checkout";
  return (
    // --page-top is the height already stuck to the top of the window, so a page's own sticky header sits under it
    <div className={`mx-auto flex min-h-screen w-full max-w-[430px] flex-col bg-surface-alt md:max-w-6xl ${staff ? "lg:max-w-[1360px] 2xl:max-w-[1640px]" : "lg:max-w-7xl"} ${pageNav ? "[--page-top:2.75rem] md:[--page-top:6.25rem]" : "[--page-top:0px] md:[--page-top:3.5rem]"}`}>
      <nav
        aria-label="Main"
        className={`${staff ? "max-md:hidden " : ""}fixed bottom-0 left-1/2 z-40 flex h-14 w-full max-w-[430px] -translate-x-1/2 border-t border-hairline bg-surface md:sticky md:top-0 md:left-auto md:order-first md:max-w-none md:translate-x-0 md:border-b md:border-t-0`}
      >
        <Link to="/" aria-label="Lazaada home" className="hidden items-center gap-2 px-4 t-title font-bold text-pink md:flex">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-lg bg-pink text-white">L</span>
          Lazaada
        </Link>
        <div className="hidden items-center pr-2 md:order-last md:flex"><NotificationBell /></div>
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
                      {badge(t.to).n > 0 ? (
                        <span className="t-badge absolute -right-2 -top-1 rounded-full bg-pink px-1 text-white" role="img" aria-label={`${badge(t.to).n} ${badge(t.to).label}`}>{badge(t.to).n}</span>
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
      <main className={`flex-1 ${staff ? "md:pb-0" : "pb-14 md:pb-0"}`}>
        {pageNav ? <PageNav /> : null}
        {staff ? null : <CurrencyNote />}
        <Outlet />
        {footer ? <SiteFooter lift={pathname.startsWith("/p/")} /> : null}
        {staff ? null : <ToTop />}
      </main>
      <ScrollRestoration />
      <ScrollReveal />
      <CookieBanner />
      <SupportWidget />
    </div>
  );
}
