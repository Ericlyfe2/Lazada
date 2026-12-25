import { Link, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { formatAddress, type ReceiptPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { ErrorCard, Section } from "../../components/ui/States";

/** What the receipt says about the money. Hand-recorded payments are never described as provider-confirmed. */
function confirmationText(p: ReceiptPayload["payment"]): string {
  if (p.confirmation === "provider") return "Confirmed by the payment provider";
  if (p.confirmation === "manual") return "Recorded as paid by Lazaada staff";
  if (p.status === "REFUNDED") return "Refunded";
  if (p.status === "VOID") return "Nothing to pay";
  return p.method === "COD" || p.method === "MOMO" ? "To be paid when the order arrives" : "Waiting for payment";
}

export function ReceiptPage() {
  const { id = "" } = useParams();
  const { currency } = useCurrency();
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["receipt", user?.id, id, currency], queryFn: () => api<ReceiptPayload>(`/orders/${id}/receipt`), retry: false });

  if (q.isError) {
    return (
      <div className="p-4">
        <ErrorCard message="We could not find that receipt." onRetry={() => void q.refetch()} />
        <Link to="/orders" className="t-body mt-3 inline-block underline underline-offset-2">Back to my orders</Link>
      </div>
    );
  }
  if (!q.data) return <div className="skeleton m-3 h-64 rounded-card" aria-hidden="true" />;
  const r = q.data;
  const shops = [...new Set(r.lines.map((l) => l.shop))];

  return (
    <article className="pb-24" data-testid="receipt">
      <header className="px-3 py-3" style={{ background: "var(--brand-pink-grad)" }}>
        <h1 className="t-display">Receipt</h1>
        <p className="t-meta">Order {r.number} · {new Date(r.placedAt).toLocaleDateString()}</p>
        <Link to={`/support?order=${encodeURIComponent(id)}`} className="t-meta mt-1 inline-block font-semibold underline underline-offset-2">Get help with this order</Link>
      </header>

      {shops.map((shop) => (
        <Section key={shop} className="mt-2 p-3">
          <h2 className="t-title mb-1">Sold by {shop}</h2>
          <ul className="divide-y divide-hairline">
            {r.lines.filter((l) => l.shop === shop).map((l, i) => (
              <li key={i} className="t-body flex justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="block truncate">{l.title}</span>
                  <span className="t-meta block text-ink-600">{l.qty} × {l.unitPrice.formatted}</span>
                </span>
                <span className="shrink-0 tabular-nums">{l.lineTotal.formatted}</span>
              </li>
            ))}
          </ul>
        </Section>
      ))}

      <Section className="space-y-1 p-3">
        <div className="t-body flex justify-between"><span>Items</span><span>{r.subtotal.formatted}</span></div>
        <div className="t-body flex justify-between"><span>Delivery</span><span>{r.shipping.baseMinor === 0 ? "Free" : r.shipping.formatted}</span></div>
        {r.tax.baseMinor > 0 ? <div className="t-body flex justify-between"><span>Service fee</span><span>{r.tax.formatted}</span></div> : null}
        {r.discount.baseMinor > 0 ? <div className="t-body flex justify-between gap-2"><span className="min-w-0 [overflow-wrap:anywhere]">Voucher{r.voucher ? ` (${r.voucher})` : ""}</span><span data-testid="receipt-discount">−{r.discount.formatted}</span></div> : null}
        <div className="t-price flex justify-between border-t border-hairline pt-2"><span>Total</span><span className="text-pink" data-testid="receipt-total">{r.total.formatted}</span></div>
        <p className="t-meta text-ink-600">{r.settlementNote}</p>
      </Section>

      <Section className="space-y-1 p-3">
        <h2 className="t-title">Payment</h2>
        <p className="t-body" data-testid="receipt-payment">{r.payment.methodLabel}</p>
        <p className="t-body font-semibold" data-testid="receipt-confirmation">{confirmationText(r.payment)}</p>
        {r.payment.paidAt ? <p className="t-meta text-ink-600">Paid {new Date(r.payment.paidAt).toLocaleString()}</p> : null}
        {r.payment.wallet ? <p className="t-meta text-ink-600">From wallet {r.payment.wallet}</p> : null}
        {r.payment.reference ? <p className="t-meta text-ink-600">Provider reference {r.payment.reference}</p> : null}
      </Section>

      {r.deliverTo ? (
        <Section className="p-3">
          <h2 className="t-title mb-1">Delivered to</h2>
          <p className="t-body">{r.deliverTo.name}</p>
          <p className="t-body text-ink-600">{formatAddress(r.deliverTo)}</p>
          <p className="t-body text-ink-600">{r.deliverTo.phone}</p>
        </Section>
      ) : null}

      <div className="flex flex-wrap gap-2 px-3 print:hidden">
        <button type="button" onClick={() => window.print()} className="rounded-pill bg-pink px-6 py-2.5 t-body font-semibold text-white">Print receipt</button>
        <Link to="/orders" className="rounded-pill border border-hairline px-6 py-2.5 t-body">My orders</Link>
      </div>
    </article>
  );
}
