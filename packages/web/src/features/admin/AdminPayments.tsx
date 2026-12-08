import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AdminPayment, AdminPaymentDetail, AdminPaymentList } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Table, inputCls } from "./cells";

const TAKE = 25;

/** What the verification column may say. Manual records are never shown as verified. */
function verificationLabel(p: AdminPayment): string {
  if (p.verified) return "Provider verified";
  if (p.paidAt) return "Recorded by hand";
  return "Not confirmed";
}

function History({ orderId }: { orderId: string }) {
  const q = useQuery({
    queryKey: ["admin", "payment", orderId],
    queryFn: () => api<AdminPaymentDetail>(`/admin/payments/${orderId}`),
  });
  if (q.isError) return <ErrorCard message="Could not load the payment history." onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-16 rounded-card" aria-hidden="true" />;
  if (q.data.events.length === 0) return <p className="t-meta px-2 py-2 text-ink-600">No changes recorded yet.</p>;
  return (
    <ol className="space-y-1 px-2 py-2">
      {q.data.events.map((e) => (
        <li key={e.id} className="t-meta text-ink-600">
          <span className="font-semibold text-ink">{e.status}</span> · GH₵ {e.amount} · {e.source === "MANUAL" ? "recorded by hand" : "provider"}
          {e.reference ? ` · ref ${e.reference}` : ""}
          {e.recordedBy ? ` · ${e.recordedBy}` : ""} · {new Date(e.at).toLocaleString()}
        </li>
      ))}
    </ol>
  );
}

export function AdminPayments() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [method, setMethod] = useState("");
  const [verification, setVerification] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);

  const params = new URLSearchParams({ page: String(page), take: String(TAKE) });
  if (q.trim()) params.set("q", q.trim());
  if (status) params.set("status", status);
  if (method) params.set("method", method);
  if (verification) params.set("verification", verification);
  const key = params.toString();

  const list = useQuery({
    queryKey: ["admin", "payments", key],
    queryFn: () => api<AdminPaymentList>(`/admin/payments?${key}`),
    placeholderData: (prev) => prev,
  });

  // Any filter change starts again at page one.
  const change = (set: (v: string) => void) => (v: string) => {
    set(v);
    setPage(1);
    setOpen(null);
  };

  const clear = () => {
    setQ("");
    setStatus("");
    setMethod("");
    setVerification("");
    setPage(1);
    setOpen(null);
  };

  const total = list.data?.total ?? 0;
  const first = total === 0 ? 0 : (page - 1) * TAKE + 1;
  const last = Math.min(page * TAKE, total);

  return (
    <>
      <p className="t-meta text-ink-600">
        Recording a payment by hand never marks it provider-verified. Only a payment provider can confirm the money.
      </p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <input
          aria-label="Search payments"
          placeholder="Order, reference or customer…"
          value={q}
          onChange={(e) => change(setQ)(e.target.value)}
          className={`${inputCls} bg-surface lg:col-span-2`}
        />
        <select aria-label="Payment status" value={status} onChange={(e) => change(setStatus)(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any status</option>
          <option value="PENDING">Pending</option>
          <option value="PAID">Paid</option>
          <option value="REFUNDED">Refunded</option>
          <option value="VOID">Void</option>
        </select>
        <select aria-label="Payment method" value={method} onChange={(e) => change(setMethod)(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any method</option>
          <option value="MOMO">Mobile Money</option>
          <option value="COD">Cash on delivery</option>
        </select>
        <select aria-label="Verification" value={verification} onChange={(e) => change(setVerification)(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any verification</option>
          <option value="verified">Provider verified</option>
          <option value="manual">Recorded by hand</option>
          <option value="unverified">Not provider verified</option>
        </select>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="t-meta text-ink-600" aria-live="polite">
          {list.data ? `${first}–${last} of ${total} payments` : "Loading payments…"}
        </p>
        <button type="button" onClick={clear} className="t-meta rounded-pill border border-hairline px-3 py-1">Clear filters</button>
      </div>
      {list.isError ? <ErrorCard message="Could not load payments." onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Payments" head={["Order", "Customer", "Method", "Amount", "Status", "Verification", "Reference", "Updated"]}>
          {list.data.items.length === 0 ? (
            <tr><td colSpan={8} className="t-body px-2 py-6 text-center text-ink-600">No payments match these filters.</td></tr>
          ) : list.data.items.map((p) => (
            <Fragment key={p.orderId}>
            <tr>
              <td className="px-2 font-mono text-xs">{p.orderId.slice(0, 8)}…</td>
              <td className="px-2">{p.customer}</td>
              <td className="px-2">{p.method === "MOMO" ? "Mobile Money" : "Cash on delivery"}</td>
              <td className="px-2 tabular-nums">GH₵ {p.amount}</td>
              <td className="px-2">{p.status}</td>
              <td className={`px-2 ${p.verified ? "font-semibold" : "text-ink-600"}`}>{verificationLabel(p)}</td>
              <td className="px-2">{p.reference ?? "—"}</td>
              <td className="px-2">
                <button type="button" onClick={() => setOpen(open === p.orderId ? null : p.orderId)} className="rounded-badge px-1.5 py-1 text-left underline-offset-2 hover:underline">
                  {new Date(p.updatedAt).toLocaleDateString()} · {open === p.orderId ? "hide history" : "history"}
                </button>
              </td>
            </tr>
            {open === p.orderId ? (
              <tr><td colSpan={8} className="bg-pink-soft"><History orderId={p.orderId} /></td></tr>
            ) : null}
            </Fragment>
          ))}
        </Table>
      ) : list.isLoading ? <div className="skeleton h-40 rounded-card" aria-hidden="true" /> : null}
      <div className="flex items-center justify-end gap-2">
        <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="t-body rounded-pill border border-hairline px-4 py-1.5 disabled:opacity-50">Previous</button>
        <button type="button" disabled={last >= total} onClick={() => setPage((p) => p + 1)} className="t-body rounded-pill border border-hairline px-4 py-1.5 disabled:opacity-50">Next</button>
      </div>
    </>
  );
}
