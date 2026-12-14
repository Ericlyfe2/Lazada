import { useState } from "react";
import { Link } from "react-router";
import { METHOD_LABELS, type AdminInvoice, type PaymentStatus } from "@lazaada/shared";
import { downloadFile } from "../../lib/download";
import { ErrorCard } from "../../components/ui/States";
import { Pager, Table, inputCls } from "./cells";
import { usePagedList } from "./hooks";

export const INVOICE_STATE: Record<PaymentStatus, { label: string; tone: string }> = {
  PENDING: { label: "Due", tone: "bg-accent-yellow/30 text-ink-900" },
  PAID: { label: "Paid", tone: "bg-accent-green/10 text-accent-green" },
  REFUNDED: { label: "Refunded", tone: "bg-surface-alt text-ink-600" },
  VOID: { label: "Void", tone: "bg-surface-alt text-ink-600" },
};

export function InvoiceState({ status }: { status: PaymentStatus }) {
  const s = INVOICE_STATE[status];
  return <span className={`t-badge inline-block justify-self-start rounded-badge px-1.5 py-0.5 font-semibold ${s.tone}`}>{s.label}</span>;
}

/** One invoice for every payment the shop has ever recorded, whatever the method. */
export function AdminInvoices() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [method, setMethod] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filters = { q: q.trim(), status, method, from, to };
  const list = usePagedList<AdminInvoice>("invoices", filters);

  const exportCsv = async () => {
    setBusy(true);
    setError(null);
    try {
      const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
      await downloadFile(`/admin/invoices/export.csv?${query}`, `lazaada-invoices-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The export failed.");
    } finally {
      setBusy(false);
    }
  };
  const clear = () => {
    for (const set of [setQ, setStatus, setMethod, setFrom, setTo]) set("");
  };

  return (
    <div className="space-y-3">
      <p className="t-meta text-ink-600">Every payment has one invoice with its own number: card, crypto, PayPal and pay on delivery. Open one to print it or save it as a PDF.</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
        <input aria-label="Search invoices" placeholder="Invoice, order, reference or customer…" value={q} onChange={(e) => setQ(e.target.value)} maxLength={120} className={`${inputCls} bg-surface sm:col-span-2`} />
        <select aria-label="Invoice status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any status</option>
          {Object.entries(INVOICE_STATE).map(([v, s]) => <option key={v} value={v}>{s.label}</option>)}
        </select>
        <select aria-label="Payment method" value={method} onChange={(e) => setMethod(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any method</option>
          {Object.entries(METHOD_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <label className="t-meta flex items-center gap-2 text-ink-600">From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} min-w-0 flex-1 bg-surface`} /></label>
        <label className="t-meta flex items-center gap-2 text-ink-600">To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${inputCls} min-w-0 flex-1 bg-surface`} /></label>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => void exportCsv()} disabled={busy} className="t-meta rounded-pill border border-hairline bg-surface px-3 py-1 disabled:opacity-60">{busy ? "Preparing…" : "Download CSV"}</button>
        <button type="button" onClick={clear} className="t-meta rounded-pill border border-hairline bg-surface px-3 py-1">Clear filters</button>
      </div>
      {error ? <p role="alert" className="t-meta text-mall">{error}</p> : null}
      {list.isError ? <ErrorCard message="Could not load invoices." onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Invoices" head={["Invoice", "Date", "Customer", "Method", "Total", "Refunded", "Status", ""]}>
          {list.data.items.length === 0 ? (
            <tr><td colSpan={8} className="t-body px-2 py-6 text-center text-ink-600">No invoices match these filters.</td></tr>
          ) : list.data.items.map((i) => (
            <tr key={i.orderId}>
              <td className="px-2 font-semibold tabular-nums">{i.number}</td>
              <td className="px-2">{new Date(i.issuedAt).toLocaleDateString("en-US")}</td>
              <td className="px-2 [overflow-wrap:anywhere]">{i.customer}</td>
              <td className="px-2">{i.methodLabel}</td>
              <td className="px-2 tabular-nums">${i.total}</td>
              <td className="px-2 tabular-nums">{i.refunded === "0.00" ? "—" : `$${i.refunded}`}</td>
              <td className="px-2"><InvoiceState status={i.status} /></td>
              <td className="px-2"><Link to={`/admin/invoices/${i.orderId}`} aria-label={`Open invoice ${i.number}`} className="font-semibold text-pink underline-offset-2 hover:underline">Open</Link></td>
            </tr>
          ))}
        </Table>
      ) : list.isLoading ? <div className="skeleton h-40 rounded-card" aria-hidden="true" /> : null}
      <Pager data={list.data} noun="invoices" onPage={list.setPage} />
    </div>
  );
}
