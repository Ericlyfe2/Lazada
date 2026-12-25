import { useEffect } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { METHOD_LABELS, isHostedProvider, isOnlineMethod, type OrderPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { noPhoto } from "../../lib/imageFallback";
import { Icon } from "../../components/ui/Icon";

const PARCEL_STATE = { PENDING: "Being prepared", IN_TRANSIT: "On its way", DELIVERED: "Delivered", EXCEPTION: "Problem with this parcel" } as const;
const PAID_STATE = { PENDING: "to pay on delivery", PAID: "paid", REFUNDED: "refunded", VOID: "nothing to pay" } as const;
/** An online order that is not paid yet is waiting for the wallet, not for the rider. */
const paidState = (method: string, status: keyof typeof PAID_STATE): string => (status === "PENDING" && isOnlineMethod(method) ? "awaiting payment" : PAID_STATE[status]);

/** One order in full: what was bought, what was charged, where it is, and the steps still open to the customer. */
export function OrderDetails({ order, onChange, onClose }: { order: OrderPayload; onChange: (o: OrderPayload) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: (id: string) => api<OrderPayload>(`/orders/${id}/cancel`, { method: "POST" }),
    onSuccess: onChange,
    onSettled: () => qc.invalidateQueries({ queryKey: ["orders"] }),
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/40 md:items-center" role="dialog" aria-modal="true" aria-label="Order details" onClick={onClose}>
      <div className="mx-auto max-h-[80vh] w-full max-w-[430px] overflow-y-auto rounded-t-card bg-surface p-4 md:rounded-card" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="t-title">Order details</h2>
          <button type="button" aria-label="Close details" onClick={onClose}><Icon name="close" /></button>
        </div>
        <ul className="divide-y divide-hairline">
          {order.items.map((i, idx) => {
            const line = (
              <>
                {i.imageUrl ? <img src={i.imageUrl} alt="" onError={noPhoto} className="h-11 w-11 shrink-0 rounded-badge bg-surface-alt object-cover" /> : null}
                <span className={`line-clamp-2 min-w-0 flex-1 ${i.slug ? "underline-offset-2 hover:underline" : ""}`}>{i.qty}× {i.title}</span>
                <span className="shrink-0">{i.lineTotal.formatted}</span>
              </>
            );
            return <li key={idx} className="t-body">{i.slug ? <Link to={`/p/${i.slug}`} className="flex items-center gap-2 py-2">{line}</Link> : <span className="flex items-center gap-2 py-2">{line}</span>}</li>;
          })}
        </ul>
        <div className="t-body mt-2 flex justify-between"><span>Shipping</span><span>{order.shipping.formatted}</span></div>
        {order.tax.baseMinor > 0 ? <div className="t-body mt-1 flex justify-between"><span>Service fee</span><span>{order.tax.formatted}</span></div> : null}
        {order.discount.baseMinor > 0 ? <div className="t-body mt-1 flex justify-between gap-2"><span className="min-w-0 [overflow-wrap:anywhere]">Voucher{order.voucher ? ` (${order.voucher})` : ""}</span><span>−{order.discount.formatted}</span></div> : null}
        <div className="t-price mt-1 flex justify-between"><span>Total</span><span className="text-pink">{order.total.formatted}</span></div>
        {order.payment ? <p className="t-body mt-2">{METHOD_LABELS[order.payment.method] ?? order.payment.method} · {paidState(order.payment.method, order.payment.status)}</p> : null}
        {order.payment && isHostedProvider(order.payment.method) && order.payment.status === "PENDING" && order.paymentAttempt ? (
          <Link to={`/pay/return?attempt=${order.paymentAttempt.id}&cancelled=1`} className="mt-2 inline-block rounded-pill bg-accent-orange px-4 py-1.5 t-body font-semibold text-white" data-testid="pay-now">Pay now</Link>
        ) : null}
        {order.payment?.method === "ZAZAPAY" && order.payment.status === "PENDING" && order.paymentAttempt ? (
          <Link to={`/pay/return?attempt=${order.paymentAttempt.id}`} className="mt-2 inline-block rounded-pill bg-accent-orange px-4 py-1.5 t-body font-semibold text-white" data-testid="zaza-pay">Pay with crypto</Link>
        ) : null}
        {order.payment?.method === "USDT_TRC20" && order.payment.status === "PENDING" && order.paymentAttempt ? (
          <Link to={`/pay/return?attempt=${order.paymentAttempt.id}`} className="mt-2 inline-block rounded-pill bg-accent-orange px-4 py-1.5 t-body font-semibold text-white" data-testid="usdt-pay">Pay or confirm USDT</Link>
        ) : null}
        {order.status !== "CANCELLED" ? (
          <Link to={`/orders/${order.id}/track`} className="mt-2 flex items-center justify-center gap-2 rounded-pill bg-pink py-2.5 t-body font-semibold text-white">
            <Icon name="truck" size={18} />
            Track package
          </Link>
        ) : null}
        <Link to={`/orders/${order.id}/receipt`} className="t-meta mt-1 inline-block underline underline-offset-2">View receipt</Link>
        <Link to={`/support?order=${order.id}`} className="t-meta ml-3 mt-1 inline-block underline underline-offset-2" data-testid="order-help">Get help with this order</Link>
        <ul className="t-meta mt-1 text-ink-600">
          {order.shipments.map((s, i) => <li key={i}>{s.seller}: {s.status.toLowerCase()}</li>)}
        </ul>
        {order.parcels && order.parcels.length > 0 ? (
          <div className="mt-3 rounded-card bg-surface-alt p-3" aria-label="Parcel tracking">
            <h3 className="t-body font-semibold">Tracking</h3>
            <ul className="t-meta mt-1 space-y-1">
              {order.parcels.map((p) => (
                <li key={p.trackingNumber}>
                  <span className="font-medium">{PARCEL_STATE[p.status]}</span>{p.carrier ? ` · ${p.carrier}` : ""} · {p.trackingNumber}
                  {p.trackingUrl ? <> · <a href={p.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Track</a></> : null}
                  {p.estimatedDelivery && p.status !== "DELIVERED" ? <span className="block text-ink-600">Estimated delivery: {new Date(p.estimatedDelivery).toLocaleDateString("en-US", { day: "numeric", month: "short" })}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="t-meta mt-2 text-ink-600">{order.settlementNote}</p>
        {order.displayCurrency !== "USD" ? <p className="t-meta text-ink-400">Rate frozen at {order.frozenRate} ({order.displayCurrency} per $1)</p> : null}
        {cancel.isError ? <p role="alert" className="t-meta mt-2 text-mall">{cancel.error.message}</p> : null}
        {order.canCancel ? (
          <button type="button" disabled={cancel.isPending} onClick={() => window.confirm("Cancel this order?") && cancel.mutate(order.id)}
            className="mt-3 w-full rounded-pill border border-pink/40 py-2.5 t-body font-semibold text-pink disabled:opacity-60">
            Cancel order
          </button>
        ) : null}
      </div>
    </div>
  );
}
