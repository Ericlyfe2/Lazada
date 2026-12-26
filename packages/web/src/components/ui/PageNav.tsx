import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { CategoryNode } from "@lazaada/shared";
import { useBack } from "../../lib/useBack";
import { api } from "../../lib/api";
import { BRAND, CONTACT, SOCIALS, TAGLINE } from "../../lib/contact";
import { Icon, type IconName } from "./Icon";
import { CurrencySwitcher } from "./CurrencySwitcher";
import { floatingSpots } from "./floating";
import { NotificationBell } from "../support/NotificationBell";
import { SUPPORT_PHONE_DISPLAY, SUPPORT_TEL_URL, SUPPORT_WHATSAPP_URL } from "@lazaada/shared";

type Crumb = { label: string; to?: string };
/** Where a page sits, and where "Back" goes when there is no history to go back through. */
interface Place {
  trail: Crumb[];
  parent: string;
  /** Set when "Back" must always go to the parent instead of through history. */
  fixed?: string;
}

const ACCOUNT: Crumb = { label: "Account", to: "/account" };
const ORDERS: Crumb = { label: "My orders", to: "/orders" };
const page = (label: string, parent = "/", ...before: Crumb[]): Place => ({ trail: [...before, { label }], parent });

export function placeOf(pathname: string): Place {
  if (/^\/orders\/[^/]+\/receipt/.test(pathname)) return page("Receipt", "/orders", ORDERS);
  if (/^\/orders\/[^/]+\/track/.test(pathname)) return page("Track", "/orders", ORDERS);
  if (pathname.startsWith("/p/")) return page("Product");
  if (pathname.startsWith("/c/")) return page("Category");
  switch (pathname) {
    case "/mall": return page("Mall");
    case "/cart": return page("Cart");
    case "/checkout": return { ...page("Checkout", "/cart", { label: "Cart", to: "/cart" }), fixed: "Back to cart" };
    case "/search": return page("Search");
    case "/image-search": return page("Image search", "/search", { label: "Search", to: "/search" });
    case "/account": return page("Account");
    case "/categories": return page("Categories");
    case "/support": return page("Customer support");
    case "/orders": return page("My orders", "/account", ACCOUNT);
    case "/wishlist": return page("Wishlist", "/account", ACCOUNT);
    case "/sell": return page("Sell", "/account", ACCOUNT);
    case "/wallet": return page("Wallet", "/account", ACCOUNT);
    case "/rewards": return page("Rewards", "/account", ACCOUNT);
    case "/vouchers": return page("Vouchers", "/account", ACCOUNT);
    case "/payment-methods": return page("Ways to pay", "/account", ACCOUNT);
    case "/coins": return page("Coins", "/account", ACCOUNT);
    case "/live": return page("Live", "/account", ACCOUNT);
    case "/affiliates": return page("Affiliates", "/account", ACCOUNT);
    case "/games": return page("Games", "/account", ACCOUNT);
    case "/deliveries": return page("My deliveries", "/account", ACCOUNT);
    case "/pay/return": return page("Payment", "/orders", ORDERS);
    case "/login": return page("Sign in");
    case "/register": return page("Create account");
    case "/forgot-password": return page("Forgot password", "/login", { label: "Sign in", to: "/login" });
    case "/reset-password": return page("Reset password", "/login", { label: "Sign in", to: "/login" });
    case "/verify-email": return page("Verify email", "/login", { label: "Sign in", to: "/login" });
    case "/terms": return page("Terms", "/account");
    case "/privacy": return page("Privacy", "/account");
    default: return page("Lazaada");
  }
}

// Home and Cart already live in the main bar, so they are not repeated here — only shortcuts the main bar lacks.
const SHORTCUTS: { to: string; label: string; aria: string; icon: IconName }[] = [
  { to: "/search", label: "Search", aria: "Search the shop", icon: "search" },
  { to: "/support", label: "Help", aria: "Customer support", icon: "headset" },
  { to: "/orders", label: "Orders", aria: "Go to my orders", icon: "box" },
  { to: "/wishlist", label: "Wishlist", aria: "Go to my wishlist", icon: "heart" },
];

/** The bar at the top of every shop page below Home: Back, where you are, and shortcuts. */
export function PageNav() {
  const { pathname } = useLocation();
  const place = placeOf(pathname);
  const back = useBack(place.parent);
  const button = "flex h-8 items-center gap-1.5 rounded-pill border border-hairline bg-surface text-ink-900 transition-colors hover:border-pink/50 hover:bg-pink-soft hover:text-pink";

  return (
    <div data-testid="page-nav" className="sticky top-0 z-40 flex h-11 items-center gap-2 border-b border-hairline bg-surface/95 px-2 backdrop-blur md:top-14 md:px-4">
      {place.fixed ? (
        <Link to={place.parent} className={`${button} shrink-0 pl-2 pr-3 t-meta font-semibold`}>
          <Icon name="back" size={16} />
          {place.fixed}
        </Link>
      ) : (
        <button type="button" aria-label="Go back" onClick={back} className={`${button} shrink-0 px-2 t-meta font-semibold sm:pl-2 sm:pr-3`}>
          <Icon name="back" size={16} />
          <span className="hidden sm:inline">Back</span>
        </button>
      )}
      <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
        <ol className="t-meta flex items-center gap-1 overflow-hidden whitespace-nowrap text-ink-600">
          {place.trail.map((c, i) => (
            <li key={c.label} className="flex min-w-0 items-center gap-1">
              {i > 0 ? <Icon name="chevron" size={12} className="shrink-0 text-ink-400" /> : null}
              {c.to ? (
                <Link to={c.to} className="hover:text-pink hover:underline">{c.label}</Link>
              ) : (
                <span aria-current="page" className="truncate font-semibold text-ink-900">{c.label}</span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <CurrencySwitcher />
      <span className="md:hidden"><NotificationBell /></span>
      <ul className="flex shrink-0 items-center gap-1">
        {SHORTCUTS.map((s) => (
          // Search stays visible on phones; Orders and Wishlist appear on wider screens.
          <li key={s.to} className={s.to === "/search" || s.to === "/support" ? "" : "hidden md:block"}>
            <Link to={s.to} aria-label={s.aria} className={`${button} w-8 justify-center md:w-auto md:px-3 ${pathname === s.to ? "border-pink bg-pink-soft text-pink" : ""}`}>
              <Icon name={s.icon} size={16} />
              <span className="hidden t-meta font-semibold md:inline">{s.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FOOTER: { title: string; links: [to: string, label: string][] }[] = [
  { title: "Shop", links: [["/", "Home"], ["/mall", "Mall"], ["/search", "All products"], ["/cart", "Cart"], ["/wishlist", "Wishlist"]] },
  { title: "My account", links: [["/account", "Account"], ["/orders", "My orders"], ["/sell", "Sell on Lazaada"]] },
  { title: "Help", links: [["/about", "About Lazaada"], ["/faq", "FAQ"], ["/shipping", "Shipping & delivery"], ["/returns", "Returns & refunds"], ["/support", "Contact support"]] },
  { title: "Legal", links: [["/terms", "Terms of Service"], ["/privacy", "Privacy Policy"], ["/cookies", "Cookie Policy"]] },
];

/** The site footer: brand and contact, navigation columns, a shop-by-category row and a legal bottom bar. */
export function SiteFooter({ lift }: { lift: boolean }) {
  // Shared cache key with Search and Seller, so this adds no extra request once categories are loaded once.
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<{ categories: CategoryNode[] }>("/categories") });
  const topCats = (cats.data?.categories ?? []).slice(0, 8);
  const year = new Date().getFullYear();
  const socials = SOCIALS.filter((s) => s.href);

  return (
    // `lift` leaves room for a page's own fixed action bar, which would otherwise cover the last row
    <footer className={`mt-6 bg-surface ${lift ? "pb-28" : "pb-8"}`}>
      {/* a slim brand accent so the footer reads as a deliberate band, not just where the page runs out */}
      <div className="h-1 bg-gradient-to-r from-pink via-accent-orange to-accent-yellow" aria-hidden="true" />

      <div className="mx-auto max-w-6xl px-4 pt-10 md:px-6">
        <div className="grid gap-x-8 gap-y-10 sm:grid-cols-2 md:grid-cols-6">
          <div className="sm:col-span-2">
            <Link to="/" className="inline-flex items-center gap-2 text-xl font-bold text-pink">
              <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-xl bg-pink text-lg text-white">L</span>
              {BRAND}
            </Link>
            <p className="mt-3 max-w-xs t-body leading-5 text-ink-600">{TAGLINE}</p>
            <ul className="mt-4 space-y-1.5 t-meta text-ink-600">
              <li><a href={`mailto:${CONTACT.email}`} className="hover:text-pink">{CONTACT.email}</a></li>
              <li><a href={SUPPORT_TEL_URL} className="hover:text-pink">Call {SUPPORT_PHONE_DISPLAY}</a></li>
              <li><a href={SUPPORT_WHATSAPP_URL} target="_blank" rel="noopener noreferrer" className="hover:text-pink">WhatsApp {SUPPORT_PHONE_DISPLAY}</a></li>
              <li><Link to="/support" className="hover:text-pink">Customer support centre</Link></li>
              {CONTACT.address ? <li>{CONTACT.address}</li> : null}
            </ul>
            {socials.length > 0 ? (
              <>
                <p className="mt-5 t-meta font-semibold uppercase tracking-wider text-ink-400">Follow us</p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {socials.map((s) => (
                    <li key={s.label}>
                      <a href={s.href} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 t-meta font-semibold text-ink-600 transition-colors hover:border-pink/50 hover:bg-pink-soft hover:text-pink">
                        <Icon name="globe" size={13} />
                        {s.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>

          {FOOTER.map((group) => (
            <nav key={group.title} aria-label={group.title}>
              <h2 className="t-meta mb-3 font-semibold uppercase tracking-wider text-ink-900">{group.title}</h2>
              <ul className="space-y-2.5">
                {group.links.map(([to, label]) => (
                  <li key={to + label}>
                    <Link to={to} className="t-body text-ink-600 transition-colors hover:text-pink">{label}</Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {topCats.length > 0 ? (
          <div className="mt-10 border-t border-hairline pt-6">
            <h2 className="t-meta mb-3 font-semibold uppercase tracking-wider text-ink-400">Shop by category</h2>
            <ul className="flex flex-wrap gap-2">
              {topCats.map((c) => (
                <li key={c.id}>
                  <Link to={`/c/${c.slug}`} className="rounded-pill border border-hairline px-3 py-1.5 t-meta font-semibold text-ink-600 transition-colors hover:border-pink/50 hover:bg-pink-soft hover:text-pink">{c.name}</Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mt-8 flex flex-col gap-2 border-t border-hairline pt-5 t-meta text-ink-400 sm:flex-row sm:items-center sm:justify-between">
          <p>© {year} {BRAND} · All prices in US dollars</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            <li><Link to="/terms" className="hover:text-pink">Terms</Link></li>
            <li><Link to="/privacy" className="hover:text-pink">Privacy</Link></li>
            <li><Link to="/cookies" className="hover:text-pink">Cookies</Link></li>
          </ul>
        </div>
      </div>
    </footer>
  );
}

/** A floating way back up, for the long and endless pages. */
export function ToTop() {
  const { pathname } = useLocation();
  const [show, setShow] = useState(false);
  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > window.innerHeight);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!show) return null;
  return (
    <button type="button" aria-label="Back to top" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} className={`fixed right-3 z-30 flex h-11 w-11 items-center justify-center rounded-full bg-ink-900/85 text-white shadow-lg md:right-6 ${floatingSpots(pathname).toTop}`}>
      <Icon name="up" size={20} />
    </button>
  );
}
