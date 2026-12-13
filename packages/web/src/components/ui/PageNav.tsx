import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { useBack } from "../../lib/useBack";
import { useCart } from "../../lib/hooks";
import { Icon, type IconName } from "./Icon";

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
    case "/account": return page("Account");
    case "/messages": return page("Messages");
    case "/orders": return page("My orders", "/account", ACCOUNT);
    case "/wishlist": return page("Wishlist", "/account", ACCOUNT);
    case "/sell": return page("Sell", "/account", ACCOUNT);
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

const SHORTCUTS: { to: string; label: string; aria: string; icon: IconName }[] = [
  { to: "/", label: "Home", aria: "Go to the home page", icon: "home" },
  { to: "/search", label: "Search", aria: "Search the shop", icon: "search" },
  { to: "/orders", label: "Orders", aria: "Go to my orders", icon: "box" },
  { to: "/wishlist", label: "Wishlist", aria: "Go to my wishlist", icon: "heart" },
  { to: "/cart", label: "Cart", aria: "Go to my cart", icon: "cart" },
];

/** The bar at the top of every shop page below Home: Back, where you are, and shortcuts. */
export function PageNav() {
  const { pathname } = useLocation();
  const place = placeOf(pathname);
  const back = useBack(place.parent);
  const count = useCart().data?.itemCount ?? 0;
  const button = "flex h-8 items-center gap-1.5 rounded-pill border border-hairline bg-surface text-ink-900 transition-colors hover:border-pink/50 hover:bg-pink-soft hover:text-pink";

  return (
    <div data-testid="page-nav" className="sticky top-0 z-40 flex h-11 items-center gap-2 border-b border-hairline bg-surface/95 px-2 backdrop-blur md:top-14 md:px-4">
      {place.fixed ? (
        <Link to={place.parent} className={`${button} shrink-0 pl-2 pr-3 t-meta font-semibold`}>
          <Icon name="back" size={16} />
          {place.fixed}
        </Link>
      ) : (
        <button type="button" aria-label="Go back" onClick={back} className={`${button} shrink-0 pl-2 pr-3 t-meta font-semibold`}>
          <Icon name="back" size={16} />
          Back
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
      <ul className="flex shrink-0 items-center gap-1">
        {SHORTCUTS.map((s) => (
          // the phone already has Home and Cart in its bottom bar; Home stays up here for long pages
          <li key={s.to} className={s.to === "/" || s.to === "/search" ? "" : "hidden md:block"}>
            <Link to={s.to} aria-label={s.aria} className={`${button} w-8 justify-center md:w-auto md:px-3 ${pathname === s.to ? "border-pink bg-pink-soft text-pink" : ""}`}>
              <span className="relative">
                <Icon name={s.icon} size={16} />
                {s.to === "/cart" && count > 0 ? <span className="absolute -right-1.5 -top-1.5 h-2 w-2 rounded-full bg-pink" /> : null}
              </span>
              <span className="hidden t-meta font-semibold md:inline">{s.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FOOTER: { title: string; links: [to: string, label: string, icon: IconName][] }[] = [
  { title: "Shop", links: [["/", "Home", "home"], ["/mall", "Mall", "mall"], ["/search", "Search", "search"], ["/cart", "Cart", "cart"]] },
  { title: "My account", links: [["/account", "Account", "user"], ["/orders", "My orders", "box"], ["/wishlist", "Wishlist", "heart"], ["/messages", "Messages", "chat"]] },
  { title: "More", links: [["/sell", "Sell on Lazaada", "store"], ["/terms", "Terms", "list"], ["/privacy", "Privacy", "list"]] },
];

/** Jump-anywhere buttons at the end of a page. */
export function SiteFooter({ lift }: { lift: boolean }) {
  return (
    // `lift` leaves room for a page's own fixed action bar, which would otherwise cover the last row
    <footer className={`mt-4 border-t border-hairline bg-surface px-3 pt-4 md:px-6 md:pt-6 ${lift ? "pb-24" : "pb-5"}`}>
      <nav aria-label="Footer" className="grid gap-4 md:grid-cols-3">
        {FOOTER.map((group) => (
          <div key={group.title}>
            <h2 className="t-meta mb-2 font-semibold uppercase tracking-wider text-ink-400">{group.title}</h2>
            <ul className="flex flex-wrap gap-2">
              {group.links.map(([to, label, icon]) => (
                <li key={to}>
                  <Link to={to} className="flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 t-meta font-semibold text-ink-600 transition-colors hover:border-pink/50 hover:bg-pink-soft hover:text-pink">
                    <Icon name={icon} size={14} />
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <p className="t-meta mt-4 border-t border-hairline pt-3 text-ink-400">Lazaada · All prices in US dollars</p>
    </footer>
  );
}

/** A floating way back up, for the long and endless pages. */
export function ToTop() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > window.innerHeight);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  if (!show) return null;
  return (
    // high enough on a phone to clear the tab bar and a page's own action bar
    <button type="button" aria-label="Back to top" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} className="fixed bottom-36 right-3 z-30 flex h-11 w-11 items-center justify-center rounded-full bg-ink-900/85 text-white shadow-lg md:bottom-24 md:right-6">
      <Icon name="up" size={20} />
    </button>
  );
}
