import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { AdminInvoiceDetail as Invoice } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { EmptyState, ErrorCard } from "../../components/ui/States";
import { ApiError } from "../../lib/api";
import { InvoiceState } from "./AdminInvoices";

const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

/** Hand-recorded money is never described as confirmed by a provider. */
function paymentText(i: Invoice): string {
  if (i.confirmation === "provider") return "Confirmed by the payment provider";
  if (i.confirmation === "manual") return "Recorded by Lazaada staff";
  return i.status === "VOID" ? "Nothing to pay" : "Not paid yet";
}

export function AdminInvoiceDetail() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: ["admin", "invoice", id], queryFn: () => api<Invoice>(`/admin/invoices/${id}`), retry: false });
  // "Save as PDF" names the file after the page title
  useDocumentTitle(q.data ? `${q.data.number} invoice` : "Invoice");

  if (q.isError) {
    return q.error instanceof ApiError && q.error.status === 404
      ? <EmptyState title="There is no invoice for that order." action={{ label: "All invoices", to: "/admin/invoices" }} />
      : <ErrorCard message="Could not load this invoice." onRetry={() => void q.refetch()} />;
  }
  if (!q.data) return <div className="skeleton h-96 rounded-card" aria-hidden="true" />;
  const i = q.data;
  const row = "flex justify-between gap-4";

  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <div className="flex justify-end print:hidden">
        <button type="button" onClick={() => window.print()} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">Print or save as PDF</button>
      </div>
      <article data-testid="invoice" className="invoice-sheet rounded-card bg-surface p-4 md:p-8">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-hairline pb-4">
          <div>
            <p className="t-display text-pink">{i.from[0]}</p>
            {i.from.slice(1).map((l) => <p key={l} className="t-meta text-ink-600">{l}</p>)}
          </div>
          <div className="text-right">
            <h2 className="t-display">Invoice</h2>
            <p className="t-body font-semibold tabular-nums" data-testid="invoice-number">{i.number}</p>
            <p className="t-meta text-ink-600">{day(i.issuedAt)}</p>
            <p className="mt-1"><InvoiceState status={i.status} /></p>
          </div>
        </header>

        <div className="grid gap-4 py-4 sm:grid-cols-2">
          <section>
            <h3 className="t-meta font-semibold text-ink-600">Bill to</h3>
            <p className="t-body font-semibold">{i.billTo.name}</p>
            {i.billTo.address ? <p className="t-body">{i.billTo.address}</p> : null}
            <p className="t-body [overflow-wrap:anywhere]">{i.billTo.contact}</p>
          </section>
          <section>
            <h3 className="t-meta font-semibold text-ink-600">Payment</h3>
            <p className="t-body font-semibold">{i.methodLabel}</p>
            <p className="t-body" data-testid="invoice-confirmation">{paymentText(i)}{i.paidAt ? ` on ${day(i.paidAt)}` : ""}</p>
            {i.charge ? <p className="t-body" data-testid="invoice-charge">Charged {i.charge.currency} {i.charge.amount} at {i.charge.rate} per $1</p> : null}
            {i.transactionId ? <p className="t-meta text-ink-600 [overflow-wrap:anywhere]">Transaction {i.transactionId}</p> : null}
            {i.providerReference ? <p className="t-meta text-ink-600 [overflow-wrap:anywhere]">Provider reference {i.providerReference}</p> : null}
            {i.reference ? <p className="t-meta text-ink-600 [overflow-wrap:anywhere]">Reference {i.reference}</p> : null}
            <p className="t-meta text-ink-600 [overflow-wrap:anywhere]">Order {i.orderId}</p>
          </section>
        </div>

        <table className="t-body w-full border-collapse">
          <caption className="sr-only">Items on this invoice</caption>
          <thead>
            <tr className="t-meta border-b border-hairline text-left text-ink-600">
              <th scope="col" className="py-2 pr-2 font-semibold">Item</th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">Qty</th>
              <th scope="col" className="px-2 py-2 text-right font-semibold max-sm:hidden print:table-cell">Price</th>
              <th scope="col" className="py-2 pl-2 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {i.lines.map((l, n) => (
              <tr key={n} className="align-top [break-inside:avoid]">
                <td className="py-2 pr-2 [overflow-wrap:anywhere]">{l.title}<span className="t-meta block text-ink-600">Sold by {l.shop}</span></td>
                <td className="px-2 py-2 text-right tabular-nums">{l.qty}</td>
                <td className="px-2 py-2 text-right tabular-nums max-sm:hidden print:table-cell">${l.unitPrice}</td>
                <td className="py-2 pl-2 text-right tabular-nums">${l.lineTotal}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="t-body ml-auto mt-4 max-w-xs space-y-1 tabular-nums [break-inside:avoid]">
          <p className={row}><span>Items</span><span>${i.subtotal}</span></p>
          <p className={row}><span>Delivery</span><span>${i.shipping}</span></p>
          {i.tax !== "0.00" ? <p className={row}><span>Service fee</span><span>${i.tax}</span></p> : null}
          {i.discount !== "0.00" ? <p className={row}><span className="[overflow-wrap:anywhere]">Voucher{i.voucher ? ` (${i.voucher})` : ""}</span><span>−${i.discount}</span></p> : null}
          {i.removed !== "0.00" ? <p className={row}><span>Cancelled or returned</span><span>−${i.removed}</span></p> : null}
          <p className={`${row} t-title border-t border-hairline pt-2`}><span>Total (USD)</span><span data-testid="invoice-total">${i.total}</span></p>
          <p className={row}><span>Paid</span><span>${i.paid}</span></p>
          {i.refunds.map((r) => <p key={r.reference} className={`${row} text-ink-600`}><span className="[overflow-wrap:anywhere]">Refund {day(r.at)} ({r.reference})</span><span>−${r.amount}</span></p>)}
          <p className={`${row} border-t border-hairline pt-2 font-semibold`}><span>Balance due</span><span data-testid="invoice-balance">${i.balanceDue}</span></p>
        </div>
      </article>
    </div>
  );
}
