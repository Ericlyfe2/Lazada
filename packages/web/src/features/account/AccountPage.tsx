import { MoreProducts } from "../../components/ui/MoreProducts";
import { HeroFx } from "../../components/ui/HeroFx";
import { useState } from "react";
import { Link } from "react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { formatPhone, type CourierProfile, type ProductDetail } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HorizontalRail, RailItem } from "../../components/ui/HorizontalRail";
import { Icon, type IconName } from "../../components/ui/Icon";
import { PriceTag } from "../../components/ui/PriceTag";
import { Section } from "../../components/ui/States";
import { ProfileSection } from "./ProfileSection";
import { fullName } from "../../lib/authFlow";

const ORDER_STATUS: { label: string; icon: IconName }[] = [
  { label: "To Pay", icon: "pay" }, { label: "Processing", icon: "box" }, { label: "Shipped", icon: "truck" },
  { label: "To Review", icon: "review" }, { label: "Returns", icon: "return" },
];
const GAMES = ["Save More", "Merge Boss", "Candy Block", "GoGo Match", "Lazland"];
const CHANNELS: { name: string; sub: string; to?: string }[] = [
  { name: "Sell on Lazaada", sub: "Open your shop", to: "/sell" },
  { name: "Vouchers", sub: "Collect and save" }, { name: "Rewards", sub: "More rewards" }, { name: "Flash", sub: "Deals every hour" },
  { name: "Live", sub: "Watch live now" }, { name: "Affiliates", sub: "Share links, earn" }, { name: "Mall", sub: "100% original" },
];
const UTILITY: { label: string; icon: IconName; to?: string }[] = [
  { label: "My Wishlist", icon: "heart", to: "/wishlist" }, { label: "My Reviews", icon: "review" },
  { label: "Image Search", icon: "camera" }, { label: "Help & Support", icon: "chat", to: "/support" },
];

export function AccountPage() {
  const { user, logout } = useAuth();
  const { currency } = useCurrency();
  const [more, setMore] = useState(false);
  const courier = useQuery({ queryKey: ["courier", "me", user?.id], queryFn: () => api<{ courier: CourierProfile | null }>("/me/courier"), enabled: Boolean(user) });
  const recent = (JSON.parse(localStorage.getItem("recent") ?? "[]") as string[]).slice(0, 6);
  const recentQ = useQueries({
    queries: recent.map((slug) => ({ queryKey: ["product", currency, slug], queryFn: () => api<ProductDetail>(`/products/${slug}`) })),
  });
  const items = recentQ.flatMap((q) => (q.data ? [q.data] : []));

  return (
    <div>
      <header className="fx-hero px-3 pb-4 pt-6 text-center" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        {user ? (
          <div>
            <p className="t-title">{fullName(user)}</p>
            <p className="t-meta text-ink-600">{user.email || (user.phone ? formatPhone(user.phone) : "")}</p>
            <button type="button" onClick={() => void logout()} className="t-meta mt-1 text-pink underline">Sign out</button>
          </div>
        ) : (
          <>
            <p className="t-body text-ink-600">Sign in for amazing benefits!</p>
            <div className="mt-3 flex justify-center gap-3">
              <Link to="/login" className="rounded-badge bg-pink px-10 py-2.5 t-body font-semibold text-white">Sign in</Link>
              <Link to="/register" className="rounded-badge border border-pink/40 px-8 py-2.5 t-body font-semibold text-pink">Register</Link>
            </div>
          </>
        )}
      </header>

      {user ? (
        <Section className="mt-2">
          <ProfileSection />
        </Section>
      ) : null}

      <Section className="mt-2">
        {courier.data?.courier ? (
          <Link to="/deliveries" className="t-body flex items-center justify-between px-3 pt-3 font-semibold">
            My deliveries <Icon name="chevron" size={14} />
          </Link>
        ) : null}
        {user?.isAdmin ? (
          <Link to="/admin" className="t-body flex items-center justify-between px-3 pt-3 font-semibold">
            Admin <Icon name="chevron" size={14} />
          </Link>
        ) : null}
        <div className="grid grid-cols-3 gap-2 p-3">
          {[
            { t: "Coins", s: "Tap to collect", icon: "coin" as const, cls: "bg-accent-yellow/20" },
            { t: "Vouchers", s: "Check vouchers", icon: "ticket" as const, cls: "bg-pink-soft" },
            { t: "Wallet", s: "View balance", icon: "wallet" as const, cls: "bg-surface-alt", to: "/wallet" },
          ].map((x) => {
            const body = <><Icon name={x.icon} size={20} /><p className="t-body font-semibold">{x.t}</p><p className="t-meta text-ink-600">{x.s}</p></>;
            return "to" in x && x.to ? <Link key={x.t} to={x.to} className={`rounded-card p-2 ${x.cls}`}>{body}</Link> : <div key={x.t} className={`rounded-card p-2 ${x.cls}`}>{body}</div>;
          })}
        </div>
      </Section>

      <Section>
        <HorizontalRail>
          {GAMES.map((g) => (
            <RailItem key={g}><div className="flex w-20 flex-col items-center gap-1"><span className="flex h-12 w-12 items-center justify-center rounded-card bg-accent-green/15 text-accent-green"><Icon name="gift" /></span><span className="t-meta text-center">{g}</span></div></RailItem>
          ))}
        </HorizontalRail>
      </Section>

      <Section>
        <div className="flex items-center justify-between px-3 pt-3">
          <h2 className="t-display">My Orders</h2>
          <Link to="/orders" className="t-meta flex items-center text-ink-600">View all orders <Icon name="chevron" size={14} /></Link>
        </div>
        <ul className="grid grid-cols-5 gap-1 px-1 pb-3 pt-3">
          {ORDER_STATUS.map((s) => (
            <li key={s.label}><Link to="/orders" className="flex flex-col items-center gap-1 text-center"><Icon name={s.icon} size={28} /><span className="t-meta">{s.label}</span></Link></li>
          ))}
        </ul>
      </Section>

      <Section>
        <div className="flex items-center justify-between px-3 pt-3"><h2 className="t-display">My Channels</h2></div>
        <ul className="grid grid-cols-3 gap-2 p-3">
          {(more ? CHANNELS : CHANNELS.slice(0, 3)).map((c) => {
            const body = <><p className="t-body font-semibold">{c.name}</p><p className="t-meta text-ink-600">{c.sub}</p></>;
            return <li key={c.name} className="rounded-card bg-pink-soft">{c.to ? <Link to={c.to} className="block p-2">{body}</Link> : <div className="p-2">{body}</div>}</li>;
          })}
        </ul>
        <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="t-body flex w-full items-center justify-center gap-1 pb-3">
          {more ? "Show less" : "Show more"}<Icon name="chevron" size={14} className={more ? "-rotate-90" : "rotate-90"} />
        </button>
      </Section>

      <Section>
        <div className="flex items-center justify-between px-3 pt-3"><h2 className="t-display">Finance</h2></div>
        <ul className="t-body grid grid-cols-2 gap-x-3 gap-y-2 p-3 text-ink-600">
          {["Exclusive discounts", "Fast refunds", "Quick payments", "Many ways to pay"].map((f) => <li key={f}>{f}</li>)}
        </ul>
      </Section>

      <Section>
        <div className="px-3 pt-3"><h2 className="t-display">Recently Viewed</h2></div>
        {items.length ? (
          <HorizontalRail>
            {items.map((p) => (
              <RailItem key={p.id} className="w-24"><Link to={`/p/${p.slug}`}>
                <img src={p.imageUrl ?? ""} alt={p.title} loading="lazy" className="aspect-square w-full rounded-card object-cover" />
                <PriceTag price={p.price} size="body" />
              </Link></RailItem>
            ))}
          </HorizontalRail>
        ) : <p className="t-meta px-3 pb-3 text-ink-400">Products you view will show up here.</p>}
        <ul className="grid grid-cols-4 gap-1 px-1 pb-3">
          {UTILITY.map((u) => (
            <li key={u.label} className="text-center">
              {u.to ? (
                <Link to={u.to} className="flex flex-col items-center gap-1"><Icon name={u.icon} size={28} /><span className="t-meta">{u.label}</span></Link>
              ) : (
                <span className="flex flex-col items-center gap-1 text-ink-600"><Icon name={u.icon} size={28} /><span className="t-meta">{u.label}</span></span>
              )}
            </li>
          ))}
        </ul>
      </Section>
      <MoreProducts title="Picked for you" />
    </div>
  );
}
