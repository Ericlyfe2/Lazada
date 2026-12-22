import { MoreProducts } from "../../components/ui/MoreProducts";
import { useState } from "react";
import { Link, Navigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OrderPayload } from "@lazaada/shared";
import { METHOD_LABELS, isHostedProvider, isOnlineMethod } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { Icon } from "../../components/ui/Icon";
import { EmptyState, ErrorCard } from "../../components/ui/States";

const TABS = ["ALL", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
const PARCEL_STATE = { PENDING: "Being prepared", IN_TRANSIT: "On its way", DELIVERED: "Delivered", EXCEPTION: "Problem with this parcel" } as const;
const PAID_STATE = { PENDING: "to pay on delivery", PAID: "paid", REFUNDED: "refunded", VOID: "nothing to pay" } as const;
/** An online order that is not paid yet is waiting for the wallet, not for the rider. */
const paidState = (method: string, status: keyof typeof PAID_STATE): string => (status === "PENDING" && isOnlineMethod(method) ? "awaiting payment" : PAID_STATE[status]);

export function OrdersPage() {
  const { user, ready } = useAuth();
  const { currency } = useCurrency();
  const [tab, setTab] = useState<(typeof TABS)[number]>("ALL");
  const [open, setOpen] = useState<OrderPayload | null>(null);
  const q = useQuery({ queryKey: ["orders", currency], queryFn: () => api<{ orders: OrderPayload[] }>("/orders"), enabled: Boolean(user) });
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: (id: string) => api<OrderPayload>(`/orders/${id}/cancel`, { method: "POST" }),
    onSuccess: (o) => setOpen(o),
    onSettled: () => qc.invalidateQueries({ queryKey: ["orders"] }),
  });
  if (ready && !user) return <Navigate to="/login?next=/orders" replace />;
  const orders = (q.data?.orders ?? []).filter((o) => tab === "ALL" || o.status === tab);

  return (
    <div>
      <header className="sticky top-[var(--page-top)] z-30 overflow-hidden" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <h1 className="t-display relative px-3 py-3">My Orders</h1>
        <div role="tablist" aria-label="Order status" className="no-scrollbar relative flex gap-5 overflow-x-auto px-3">
          {TABS.map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`t-body shrink-0 border-b-2 py-2 capitalize ${tab === t ? "border-pink font-semibold text-pink" : "border-transparent text-ink-600"}`}
            >
              {t.toLowerCase()}
            </button>
          ))}
        </div>
      </header>
      {q.isError ? <ErrorCard onRetry={() => void q.refetch()} /> : null}
      {q.data && orders.length === 0 ? <EmptyState title="No orders here yet." action={{ label: "Start shopping", to: "/" }} /> : null}
      <ul className="space-y-2 p-2">
        {orders.map((o) => (
          <li key={o.id}>
            <button type="button" onClick={() => setOpen(o)} className="block w-full rounded-card bg-surface p-3 text-left">
              <div className="flex justify-between">
                <span className="t-meta text-ink-600">{new Date(o.placedAt).toLocaleDateString()}</span>
                <span className="t-badge rounded-badge bg-pink-soft px-1.5 py-0.5 text-pink">{o.status}</span>
              </div>
              <p className="t-body mt-1 line-clamp-1">{o.items.map((i) => i.title).join(", ")}</p>
              <p className="t-price mt-1 text-pink">{o.total.formatted}</p>
            </button>
          </li>
        ))}
      </ul>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-end bg-black/40" role="dialog" aria-modal="true" aria-label="Order details" onClick={() => setOpen(null)}>
          <div className="mx-auto max-h-[80vh] w-full max-w-[430px] overflow-y-auto rounded-t-card bg-surface p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="t-title">Order details</h2>
              <button type="button" aria-label="Close details" onClick={() => setOpen(null)}><Icon name="close" /></button>
            </div>
            <ul className="divide-y divide-hairline">
              {open.items.map((i, idx) => (
                <li key={idx} className="t-body flex justify-between py-2"><span className="line-clamp-1 pr-2">{i.qty}× {i.title}</span><span>{i.lineTotal.formatted}</span></li>
              ))}
            </ul>
            <div className="t-body mt-2 flex justify-between"><span>Shipping</span><span>{open.shipping.formatted}</span></div>
            {open.tax.baseMinor > 0 ? <div className="t-body mt-1 flex justify-between"><span>Service fee</span><span>{open.tax.formatted}</span></div> : null}
            <div className="t-price mt-1 flex justify-between"><span>Total</span><span className="text-pink">{open.total.formatted}</span></div>
            {open.payment ? <p className="t-body mt-2">{METHOD_LABELS[open.payment.method] ?? open.payment.method} · {paidState(open.payment.method, open.payment.status)}</p> : null}
            {open.payment && isHostedProvider(open.payment.method) && open.payment.status === "PENDING" && open.paymentAttempt ? (
              <Link to={`/pay/return?attempt=${open.paymentAttempt.id}&cancelled=1`} className="mt-2 inline-block rounded-pill bg-accent-orange px-4 py-1.5 t-body font-semibold text-white" data-testid="pay-now">Pay now</Link>
            ) : null}
            {open.payment?.method === "ZAZAPAY" && open.payment.status === "PENDING" && open.paymentAttempt ? (
              <Link to={`/pay/return?attempt=${open.paymentAttempt.id}`} className="mt-2 inline-block rounded-pill bg-accent-orange px-4 py-1.5 t-body font-semibold text-white" data-testid="zaza-pay">Pay with crypto</Link>
            ) : null}
            {open.payment?.method === "USDT_TRC20" && open.payment.status === "PENDING" && open.paymentAttempt ? (
              <Link to={`/pay/return?attempt=${open.paymentAttempt.id}`} className="mt-2 inline-block rounded-pill bg-accent-orange px-4 py-1.5 t-body font-semibold text-white" data-testid="usdt-pay">Pay or confirm USDT</Link>
            ) : null}
            {open.status !== "CANCELLED" ? (
              <Link to={`/orders/${open.id}/track`} className="mt-2 flex items-center justify-center gap-2 rounded-pill bg-pink py-2.5 t-body font-semibold text-white">
                <Icon name="truck" size={18} />
                Track package
              </Link>
            ) : null}
            <Link to={`/orders/${open.id}/receipt`} className="t-meta mt-1 inline-block underline underline-offset-2">View receipt</Link>
            <Link to={`/support?order=${open.id}`} className="t-meta ml-3 mt-1 inline-block underline underline-offset-2" data-testid="order-help">Get help with this order</Link>
            <ul className="t-meta mt-1 text-ink-600">
              {open.shipments.map((s, i) => <li key={i}>{s.seller}: {s.status.toLowerCase()}</li>)}
            </ul>
            {open.parcels && open.parcels.length > 0 ? (
              <div className="mt-3 rounded-card bg-surface-alt p-3" aria-label="Parcel tracking">
                <h3 className="t-body font-semibold">Tracking</h3>
                <ul className="t-meta mt-1 space-y-1">
                  {open.parcels.map((p) => (
                    <li key={p.trackingNumber}>
                      <span className="font-medium">{PARCEL_STATE[p.status]}</span>{p.carrier ? ` · ${p.carrier}` : ""} · {p.trackingNumber}
                      {p.trackingUrl ? <> · <a href={p.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Track</a></> : null}
                      {p.estimatedDelivery && p.status !== "DELIVERED" ? <span className="block text-ink-600">Estimated delivery: {new Date(p.estimatedDelivery).toLocaleDateString("en-US", { day: "numeric", month: "short" })}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="t-meta mt-2 text-ink-600">{open.settlementNote}</p>
            {open.displayCurrency !== "USD" ? <p className="t-meta text-ink-400">Rate frozen at {open.frozenRate} ({open.displayCurrency} per $1)</p> : null}
            {cancel.isError ? <p role="alert" className="t-meta mt-2 text-mall">{cancel.error.message}</p> : null}
            {open.canCancel ? (
              <button type="button" disabled={cancel.isPending} onClick={() => window.confirm("Cancel this order?") && cancel.mutate(open.id)}
                className="mt-3 w-full rounded-pill border border-pink/40 py-2.5 t-body font-semibold text-pink disabled:opacity-60">
                Cancel order
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <MoreProducts title="Buy it again" />
    </div>
  );
}
