import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { OrderPayload, OrderView, ProductCard } from "@lazaada/shared";
import { api } from "../../lib/api";
import { noPhoto } from "../../lib/imageFallback";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { MoreProducts } from "../../components/ui/MoreProducts";
import { ProductShelf } from "../../components/ui/ProductShelf";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";
import { OrderDetails } from "./OrderDetails";
import { waitingForPayment } from "./orderState";
import { ReturnsPanel } from "./ReturnsPanel";
import { ReviewsPanel } from "./ReviewsPanel";

/** `empty` is what an order list says when it has nothing in it. */
const TABS: ({ view: OrderView; label: string; empty: string } | { view: "to_review" | "returns"; label: string })[] = [
  { view: "all", label: "All", empty: "You haven't placed any orders yet." },
  { view: "to_pay", label: "To pay", empty: "No order is waiting for payment." },
  { view: "processing", label: "Processing", empty: "No order is being prepared right now." },
  { view: "shipped", label: "Shipped", empty: "Nothing is on its way right now." },
  { view: "delivered", label: "Delivered", empty: "Nothing has been delivered yet." },
  { view: "to_review", label: "To review" },
  { view: "returns", label: "Returns" },
  { view: "cancelled", label: "Cancelled", empty: "You have no cancelled orders." },
];

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.view === params.get("view")) ?? TABS[0]!;
  const selected = useRef<HTMLButtonElement>(null);
  // eight lists do not fit across a phone, so the chosen one is brought into sight
  useEffect(() => {
    // moves the row of tabs only: scrollIntoView would also push the page heading sideways
    const chosen = selected.current;
    const row = chosen?.parentElement;
    if (chosen && row) row.scrollLeft = chosen.offsetLeft - (row.clientWidth - chosen.offsetWidth) / 2;
  }, [tab.view]);

  return (
    <div>
      <header className="sticky top-[var(--page-top)] z-30 overflow-hidden" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative px-3 py-3">My Orders</h1>
        <div role="tablist" aria-label="Order status" className="no-scrollbar relative flex gap-5 overflow-x-auto px-3">
          {TABS.map((t) => (
            <button
              key={t.view}
              ref={t.view === tab.view ? selected : null}
              type="button"
              role="tab"
              aria-selected={t.view === tab.view}
              onClick={() => setParams(t.view === "all" ? {} : { view: t.view }, { replace: true })}
              className={`t-body shrink-0 border-b-2 py-2 ${t.view === tab.view ? "border-pink font-semibold text-pink" : "border-transparent text-ink-600"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>
      {tab.view === "to_review" ? <ReviewsPanel /> : tab.view === "returns" ? <ReturnsPanel /> : "empty" in tab ? <OrderList key={tab.view} view={tab.view} empty={tab.empty} /> : null}
      <MoreProducts />
    </div>
  );
}

function OrderList({ view, empty }: { view: OrderView; empty: string }) {
  const { user } = useAuth();
  const { currency } = useCurrency();
  const [open, setOpen] = useState<OrderPayload | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const q = useInfiniteQuery({
    queryKey: ["orders", user?.id, currency, view],
    initialPageParam: "",
    queryFn: ({ pageParam }) => api<{ orders: OrderPayload[]; nextCursor: string | null }>(`/orders?${new URLSearchParams({ view, ...(pageParam ? { cursor: pageParam } : {}) }).toString()}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(user),
  });
  const orders = q.data?.pages.flatMap((p) => p.orders) ?? [];

  if (q.isError && !q.data) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load your orders." />;
  if (!q.data) return <div className="space-y-2 p-2" aria-hidden="true"><div className="skeleton h-24 rounded-card" /><div className="skeleton h-24 rounded-card" /></div>;
  if (orders.length === 0) return <EmptyState title={empty} action={{ label: "Start shopping", to: "/search" }} />;

  return (
    <>
      <ul className="grid gap-2 p-2 lg:grid-cols-2">
        {orders.map((o) => (
          <li key={o.id}>
            <button type="button" onClick={() => setOpen(o)} className="block h-full w-full rounded-card bg-surface p-3 text-left">
              <span className="flex justify-between">
                <span className="t-meta text-ink-600">{new Date(o.placedAt).toLocaleDateString()}</span>
                <span className="t-badge rounded-badge bg-pink-soft px-1.5 py-0.5 text-pink">{waitingForPayment(o) ? "TO PAY" : o.status}</span>
              </span>
              <span className="mt-2 flex items-center gap-2">
                {o.items.slice(0, 3).map((i, n) => (i.imageUrl ? <img key={n} src={i.imageUrl} alt="" loading="lazy" onError={noPhoto} className="h-12 w-12 shrink-0 rounded-badge bg-surface-alt object-cover" /> : null))}
                <span className="t-body line-clamp-2 min-w-0">{o.items.map((i) => i.title).join(", ")}</span>
              </span>
              <span className="t-price mt-1 block text-pink">{o.total.formatted}</span>
            </button>
          </li>
        ))}
      </ul>
      {q.isFetchNextPageError ? <ErrorCard onRetry={() => void q.fetchNextPage()} message="Couldn't load older orders." /> : null}
      {q.hasNextPage && !q.isFetchNextPageError ? (
        <div className="pb-3 text-center">
          <button type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} className="rounded-pill border border-hairline bg-surface px-5 py-2 t-body font-semibold disabled:opacity-60">
            {q.isFetchingNextPage ? "Loading…" : "Show older orders"}
          </button>
        </div>
      ) : null}
      {view === "all" || view === "delivered" ? <BuyAgain orders={orders} /> : null}
      {open ? <OrderDetails order={open} onChange={setOpen} onClose={close} /> : null}
    </>
  );
}

/** Products from this customer's own orders that are still on sale, newest order first. */
function BuyAgain({ orders }: { orders: OrderPayload[] }) {
  const { currency } = useCurrency();
  const { user } = useAuth();
  const slugs = [...new Set(orders.filter((o) => o.status !== "CANCELLED").flatMap((o) => o.items.flatMap((i) => (i.slug ? [i.slug] : []))))].slice(0, 12);
  const q = useQuery({
    queryKey: ["orders", user?.id, currency, "again", slugs],
    queryFn: () => api<{ items: ProductCard[] }>(`/products?${new URLSearchParams({ slugs: slugs.join(","), limit: "12" }).toString()}`),
    enabled: slugs.length > 0,
  });
  const items = [...(q.data?.items ?? [])].sort((a, b) => slugs.indexOf(a.slug) - slugs.indexOf(b.slug));
  return items.length > 0 ? <Section className="mt-2" data-testid="buy-again"><ProductShelf title="Buy it again" items={items} /></Section> : null;
}
