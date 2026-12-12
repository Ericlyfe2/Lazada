import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AdminOrder } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Pager, inputCls } from "./cells";
import { useCan, usePagedList } from "./hooks";

const FILTERS = ["", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED"];
/** Colour says how far along an order is; the word is always shown too. */
const TONE: Record<string, string> = { PROCESSING: "bg-[#fff1c2] text-[#6b4e00]", SHIPPED: "bg-[#dcebff] text-[#0b4a99]", DELIVERED: "bg-[#d9f3e5] text-[#0b6b3c]" };
const NEXT: Record<string, string[]> = { PROCESSING: ["SHIPPED", "CANCELLED"], SHIPPED: ["DELIVERED", "RETURNED"], DELIVERED: ["RETURNED"] };

export function AdminOrders() {
  const qc = useQueryClient();
  const mayShip = useCan("orders:manage");
  const mayRecord = useCan("payments:manage");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const list = usePagedList<AdminOrder>("orders", { status, q: q.trim() });
  const change = useMutation({
    mutationFn: (v: { path: string; body: object; method?: "POST" }) => api(`/admin/${v.path}`, { method: v.method ?? "PATCH", body: v.body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });

  /** Asks for the transaction reference; nothing is recorded without one. */
  const askReference = (question: string) => window.prompt(`${question}\nEnter the transaction id or receipt number.`)?.trim();
  const setPayment = (id: string, status: "PAID" | "REFUNDED", question: string) => {
    const reference = askReference(question);
    if (reference) change.mutate({ path: `orders/${id}/payment`, body: { status, reference } });
  };
  const refundDropped = (o: AdminOrder) => {
    const reference = askReference(`Send $${o.refundDue} back to the customer first.`);
    if (reference) change.mutate({ method: "POST", path: `orders/${o.id}/refunds`, body: { amount: o.refundDue, reference } });
  };

  return (
    <>
      <input aria-label="Search orders" placeholder="Search by customer email or order id…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} w-full bg-surface`} />
      <select aria-label="Filter orders by status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputCls} w-full bg-surface`}>
        {FILTERS.map((f) => <option key={f} value={f}>{f ? f.toLowerCase() : "all orders"}</option>)}
      </select>
      {change.isError ? <p role="alert" className="t-body text-mall">{change.error.message}</p> : null}
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data?.items.length === 0 ? <p className="t-body p-3 text-center text-ink-600">No orders.</p> : null}
      <ul className="space-y-2">
        {list.data?.items.map((o) => (
          <li key={o.id} className="rounded-card bg-surface p-3">
            <div className="flex justify-between gap-2">
              <span className="t-body truncate font-semibold">{o.email}</span>
              <span className={`t-badge self-start rounded-badge px-1.5 py-0.5 ${TONE[o.status] ?? "bg-surface-alt text-ink-600"}`}>{o.status}</span>
            </div>
            <p className="t-meta text-ink-600">{new Date(o.placedAt).toLocaleString()} · ${o.total}</p>
            {o.payment ? (
              <p className="t-meta mt-1 flex flex-wrap items-center gap-2">
                <span>{o.payment.method === "COD" || o.payment.method === "MOMO" ? "Pay on delivery" : o.payment.method} · {o.payment.status.toLowerCase()}{o.payment.status === "PAID" && !o.payment.verified ? " (recorded by hand, not verified)" : ""} · ${o.payment.amount}{o.payment.reference ? ` · ${o.payment.reference}` : ""}</span>
                {mayRecord && o.payment.status === "PENDING" ? <button type="button" onClick={() => setPayment(o.id, "PAID", "Record the payment received.")} className="font-semibold text-pink underline">Mark paid</button> : null}
                {o.refunded !== "0.00" ? <span>refunded ${o.refunded}</span> : null}
                {mayRecord && o.refundDue !== "0.00" ? <button type="button" onClick={() => refundDropped(o)} className="font-semibold text-pink underline">Record refund of ${o.refundDue}</button> : null}
                {mayRecord && o.payment.status === "PAID" ? (
                  <button type="button" onClick={() => setPayment(o.id, "REFUNDED", "Refund the whole order: send back everything not yet returned.")}
                    className="font-semibold text-pink underline">Refund whole order</button>
                ) : null}
              </p>
            ) : null}
            <ul className="mt-2 divide-y divide-hairline">
              {o.shipments.map((s) => (
                <li key={s.id} className="t-body flex items-center justify-between gap-2 py-1">
                  <span className="truncate">{s.seller}</span>
                  <select aria-label={`shipment from ${s.seller} to ${o.email}`} value={s.status} disabled={!mayShip || !NEXT[s.status] || change.isPending}
                    onChange={(e) => change.mutate({ path: `shipments/${s.id}`, body: { status: e.target.value } })}
                    className="rounded-badge border border-hairline bg-surface px-1 py-1">
                    {[s.status, ...(NEXT[s.status] ?? [])].map((v) => <option key={v} value={v}>{v.toLowerCase()}</option>)}
                  </select>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <Pager data={list.data} noun="orders" onPage={list.setPage} />
    </>
  );
}
