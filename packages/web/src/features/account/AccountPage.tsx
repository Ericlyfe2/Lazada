import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { AccountSummary, CourierProfile, OrderPayload, PaymentMethodsPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { cedis } from "../../lib/cedis";
import { noPhoto } from "../../lib/imageFallback";
import { useAccountSummary, useClearRecentlyViewed, useRecentlyViewed, useWishlist, useWishlistItems } from "../../lib/mine";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { Icon, type IconName } from "../../components/ui/Icon";
import { MoreProducts } from "../../components/ui/MoreProducts";
import { ProductShelf } from "../../components/ui/ProductShelf";
import { waitingForPayment } from "../orders/orderState";
import { ErrorCard, Section } from "../../components/ui/States";
import { useToast } from "../../components/ui/Toast";
import { ProfileSection } from "./ProfileSection";

const ORDER_STATES: { label: string; icon: IconName; view: string; count: keyof AccountSummary["orders"] }[] = [
  { label: "To Pay", icon: "pay", view: "to_pay", count: "toPay" },
  { label: "Processing", icon: "box", view: "processing", count: "processing" },
  { label: "Shipped", icon: "truck", view: "shipped", count: "shipped" },
  { label: "To Review", icon: "review", view: "to_review", count: "toReview" },
  { label: "Returns", icon: "return", view: "returns", count: "returns" },
];
const SHOP_STATE = { PENDING: "Waiting for approval", SUSPENDED: "Suspended", REJECTED: "Not approved" } as const;
const NOT_OPEN = "Not open yet";
const some = (n: number, word: string, none: string): string => (n > 0 ? `${n} ${word}` : none);

/**
 * Every row says what is true for this customer right now, read from their own records. Something Lazaada does not run yet says
 * so on the row itself, so nobody has to tap it to find out.
 */
export function AccountPage() {
  useDocumentTitle("Account");
  const { user } = useAuth();
  const summary = useAccountSummary();
  const wishlist = useWishlist();
  const methods = useQuery({ queryKey: ["payment-methods"], queryFn: () => api<PaymentMethodsPayload>("/payments/methods"), staleTime: 60_000 });
  const courier = useQuery({ queryKey: ["courier", user?.id, "me"], queryFn: () => api<{ courier: CourierProfile | null }>("/me/courier"), enabled: Boolean(user) });
  const recent = useRecentlyViewed();
  const [more, setMore] = useState(false);
  const s = summary.data;
  /** A value only the account knows: an invitation while signed out, nothing until the answer is here. */
  const mine = (value: (s: AccountSummary) => string): string => (!user ? "Sign in" : s ? value(s) : "");
  const canPay = methods.data?.methods.filter((m) => m.available).length;

  return (
    <div>
      <header className="fx-hero px-3 pb-5 pt-6 lg:px-6" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        {user ? <ProfileSection /> : (
          <div className="text-center">
            <h1 className="t-title">Your account</h1>
            <p className="t-body text-ink-600">Sign in to see your orders, wishlist and wallet.</p>
            <div className="mt-3 flex justify-center gap-3">
              <Link to="/login?next=/account" className="rounded-badge bg-pink px-10 py-2.5 t-body font-semibold text-white">Sign in</Link>
              <Link to="/register?next=/account" className="rounded-badge border border-pink/40 px-8 py-2.5 t-body font-semibold text-pink">Register</Link>
            </div>
          </div>
        )}
      </header>

      {courier.data?.courier || user?.isAdmin ? (
        <Section>
          <ul className="divide-y divide-hairline">
            {courier.data?.courier ? <Row to="/deliveries" icon="truck" label="My deliveries" /> : null}
            {user?.isAdmin ? <Row to="/admin" icon="gear" label="Admin" /> : null}
          </ul>
        </Section>
      ) : null}

      {summary.isError ? <ErrorCard onRetry={() => void summary.refetch()} message="Couldn't load the numbers for your account." /> : null}

      <div className="lg:grid lg:grid-cols-2 lg:gap-2">
        <Section><WishlistCard signedIn={Boolean(user)} count={wishlist.count} ready={wishlist.ready} /></Section>
        <Section>
          <div className="flex items-center justify-between px-3 pt-3 lg:px-4">
            <h2 className="t-title">My Orders</h2>
            <Link to="/orders" className="t-meta flex items-center text-ink-600 hover:text-pink">View all orders <Icon name="chevron" size={14} /></Link>
          </div>
          {s && s.orders.toPay > 0 ? (
            <Link to="/orders?view=to_pay" className="mx-3 mt-2 flex items-center justify-between rounded-card bg-pink-soft px-3 py-2 t-body font-semibold text-pink lg:mx-4">
              {s.orders.toPay === 1 ? "1 order is waiting for your payment" : `${s.orders.toPay} orders are waiting for your payment`}<Icon name="chevron" size={14} />
            </Link>
          ) : null}
          <ul className="grid grid-cols-5 gap-1 px-1 pb-3 pt-3">
            {ORDER_STATES.map((o) => {
              const n = s?.orders[o.count] ?? 0;
              return (
                <li key={o.view}>
                  <Link to={`/orders?view=${o.view}`} aria-label={n > 0 ? `${o.label}, ${n}` : o.label} className={`flex flex-col items-center gap-1 py-1 text-center hover:text-pink ${n > 0 ? "text-ink-900" : "text-ink-600"}`}>
                    <span className="relative"><Icon name={o.icon} size={28} />{n > 0 ? <Count n={n} /> : null}</span>
                    <span className="t-meta">{o.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {user ? <LatestOrder /> : null}
        </Section>
      </div>

      <div className="md:grid md:grid-cols-2 md:gap-x-2 xl:grid-cols-4">
        <Group title="My balances">
          <Row to="/wallet" icon="wallet" label="Wallet" value={mine((x) => cedis(x.wallet.balanceMinor))} />
          <Row to="/rewards" icon="gift" label="Rewards" value={mine((x) => (x.wallet.promoMinor > 0 ? `${cedis(x.wallet.promoMinor)} credit` : "No credit yet"))} />
          <Row to="/vouchers" icon="ticket" label="Vouchers" value={mine((x) => some(x.vouchers.ready, "to use", some(x.vouchers.open, "to claim", "None right now")))} />
          <Row to="/coins" icon="coin" label="Coins" value={NOT_OPEN} off />
        </Group>
        <Group title="Finance">
          <Row to="/orders?view=to_pay" icon="pay" label="Pay for an order" value={mine((x) => some(x.orders.toPay, "waiting", "Nothing to pay"))} />
          <Row to="/payment-methods" icon="list" label="Ways to pay" value={canPay === undefined ? "" : some(canPay, "available", "None right now")} />
          <Row to="/orders?view=returns" icon="return" label="Returns and refunds" value={mine((x) => some(x.orders.returns, "open", "None open"))} />
          <Row to="/search?deals=true" icon="tag" label="Discounts" value="Reduced products" />
        </Group>
        <Group title="My Channels" footer={
          <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="t-body flex w-full items-center justify-center gap-1 border-t border-hairline py-2.5 text-ink-600 hover:text-pink">
            {more ? "Show less" : "Show more"}<Icon name="chevron" size={14} className={more ? "-rotate-90" : "rotate-90"} />
          </button>
        }>
          <Row to="/sell" icon="store" label="Sell on Lazaada" value={mine((x) => (!x.shop ? "Open your shop" : x.shop.status === "APPROVED" ? x.shop.name : SHOP_STATE[x.shop.status]))} />
          <Row to="/mall" icon="mall" label="Mall" value="Official brands" />
          <Row to="/#flash-sale" icon="activity" label="Flash Sale" value="On the home page" />
          {more ? (
            <>
              <Row to="/live" icon="camera" label="Live" value={NOT_OPEN} off />
              <Row to="/affiliates" icon="link" label="Affiliates" value={NOT_OPEN} off />
              <Row to="/games" icon="star" label="Games" value={NOT_OPEN} off />
            </>
          ) : null}
        </Group>
        <Group title="Tools and help">
          <Row to="/orders?view=to_review" icon="review" label="My Reviews" value={mine((x) => some(x.orders.toReview, "to write", "Nothing to write"))} />
          <Row to="/image-search" icon="camera" label="Image Search" value="Find it from a photo" />
          <Row to="/support" icon="headset" label="Help & Support" value="Chat, WhatsApp, call" />
        </Group>
      </div>

      <RecentlyViewed />
      <MoreProducts exclude={[...(wishlist.ids ?? []), ...(recent.data?.items.map((p) => p.id) ?? [])]} />
    </div>
  );
}

/** The order somebody opening this page most often came to check. */
function LatestOrder() {
  const { user } = useAuth();
  const { currency } = useCurrency();
  const q = useQuery({ queryKey: ["orders", user?.id, currency, "latest"], queryFn: () => api<{ orders: OrderPayload[] }>("/orders?limit=1"), staleTime: 0 });
  const o = q.data?.orders[0];
  if (!o) return null; // no orders yet, or the numbers above already say the shop could not be reached
  const photo = o.items.find((i) => i.imageUrl)?.imageUrl;
  return (
    <Link to="/orders" data-testid="latest-order" className="flex items-center gap-3 border-t border-hairline px-3 py-3 hover:text-pink lg:px-4">
      {photo ? <img src={photo} alt="" loading="lazy" onError={noPhoto} className="h-14 w-14 shrink-0 rounded-card bg-surface-alt object-cover" /> : null}
      <span className="min-w-0 flex-1">
        <span className="t-meta block text-ink-600">Latest order, {new Date(o.placedAt).toLocaleDateString()}</span>
        <span className="t-body line-clamp-1">{o.items.map((i) => i.title).join(", ")}</span>
        <span className="t-body font-semibold">{o.total.formatted}</span>
      </span>
      <span className="t-badge shrink-0 rounded-badge bg-pink-soft px-1.5 py-0.5 text-pink">{waitingForPayment(o) ? "TO PAY" : o.status}</span>
    </Link>
  );
}

function Count({ n }: { n: number }) {
  return <span aria-hidden="true" className="t-badge absolute -right-2.5 -top-1 min-w-4 rounded-full bg-pink px-1 py-0.5 text-center text-white">{n > 99 ? "99+" : n}</span>;
}

function Group({ title, footer, children }: { title: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <Section aria-label={title} className="flex flex-col">
      <h2 className="t-title px-3 pb-1 pt-3 lg:px-4">{title}</h2>
      <ul className="flex-1 divide-y divide-hairline">{children}</ul>
      {footer}
    </Section>
  );
}

function Row({ to, icon, label, value = "", off = false }: { to: string; icon: IconName; label: string; value?: string; off?: boolean }) {
  return (
    <li>
      <Link to={to} className={`flex min-h-12 items-center gap-3 px-3 py-2 hover:text-pink lg:px-4 ${off ? "text-ink-600" : ""}`}>
        <Icon name={icon} size={20} className={`shrink-0 ${off ? "text-ink-400" : "text-pink"}`} />
        <span className="t-body shrink-0 font-semibold">{label}</span>
        <span className={`t-meta ml-auto min-w-0 truncate text-right ${off ? "rounded-badge bg-surface-alt px-1.5 py-0.5" : ""} text-ink-600`}>{value}</span>
        <Icon name="chevron" size={14} className="shrink-0 text-ink-400" />
      </Link>
    </li>
  );
}

/** The wishlist comes before everything else on the page, and shows the last things saved rather than only a number. */
function WishlistCard({ signedIn, count, ready }: { signedIn: boolean; count: number; ready: boolean }) {
  const list = useWishlistItems();
  const photos = (list.data?.items ?? []).flatMap((p) => (p.imageUrl ? [{ id: p.id, url: p.imageUrl }] : [])).slice(0, 6);
  return (
    <Link to="/wishlist" data-testid="account-wishlist" className="flex h-full flex-col justify-center gap-3 p-3 hover:text-pink lg:p-4">
      <span className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-pink-soft text-pink"><Icon name="heart" size={24} filled={count > 0} /></span>
        <span className="min-w-0 flex-1">
          <span className="t-title block">Wishlist</span>
          <span className="t-meta text-ink-600" data-testid="account-wishlist-count">{!signedIn ? "Sign in to save products" : !ready ? "" : count > 0 ? `${count} saved` : "Tap a heart to save a product"}</span>
        </span>
        <Icon name="chevron" size={16} className="shrink-0 text-ink-400" />
      </span>
      {photos.length > 0 ? (
        <span className="grid grid-cols-4 gap-2 md:grid-cols-6" aria-hidden="true">
          {photos.map((p, i) => <img key={p.id} src={p.url} alt="" loading="lazy" onError={noPhoto} className={`aspect-square w-full rounded-card bg-surface-alt object-cover ${i > 3 ? "max-md:hidden" : ""}`} />)}
        </span>
      ) : null}
    </Link>
  );
}

function RecentlyViewed() {
  const q = useRecentlyViewed();
  const clear = useClearRecentlyViewed();
  const toast = useToast();
  const items = q.data?.items ?? [];
  return (
    <Section data-testid="recently-viewed" aria-label="Recently viewed">
      {items.length > 0 ? (
        <>
          <ProductShelf title="Recently Viewed" items={items} />
          <button type="button" disabled={clear.isPending} onClick={() => clear.mutate(undefined, { onError: (e) => toast(e.message, "error") })} className="t-meta absolute right-3 top-3.5 text-ink-600 underline underline-offset-2 disabled:opacity-60 lg:right-4">Clear list</button>
        </>
      ) : (
        <>
          <h2 className="t-title px-3 pt-3 lg:px-4">Recently Viewed</h2>
          {q.isError ? <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load what you viewed." /> : q.isPending ? <div className="skeleton m-3 h-24 rounded-card" aria-hidden="true" /> : (
            <p className="t-body px-3 pb-4 pt-1 text-ink-600 lg:px-4">Products you view will appear here. <Link to="/search" className="font-semibold text-pink">Browse products</Link></p>
          )}
        </>
      )}
    </Section>
  );
}
