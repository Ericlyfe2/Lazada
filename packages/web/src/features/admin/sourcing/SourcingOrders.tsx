import { useState } from "react";
import { useSearchParams } from "react-router";
import { ErrorCard } from "../../../components/ui/States";
import { Pager, inputCls } from "../cells";
import { useCan, usePagedList } from "../hooks";
import { Badge, Btn, Card, Loading, Note, StatusBadge, Tabs, label, money, useAction, when } from "./common";

interface Row {
  id: string; orderId: string; status: string; manual: boolean; items: { title: string; qty: number }[]; costMinor: string | null; currency: string | null; externalOrderId: string | null; trackingNumber: string | null; carrier: string | null; trackingUrl: string | null;
  shipments?: { id: string; trackingNumber: string; carrier: string | null; trackingUrl: string | null; status: string; estimatedDelivery: string | null }[]; lastSyncedAt?: string | null;
  rejectionReason: string | null; submittedAt: string | null; shippedAt: string | null; deliveredAt: string | null; supplier: { name: string; integration: string };
}
const NEXT: Record<string, [string, string][]> = {
  PENDING: [["SUBMITTED", "Mark as ordered"]], SUBMITTED: [["CONFIRMED", "Supplier confirmed"], ["SHIPPED", "Mark shipped"], ["REJECTED", "Supplier rejected"]], CONFIRMED: [["SHIPPED", "Mark shipped"]], SHIPPED: [["DELIVERED", "Mark delivered"]], FAILED: [["PENDING", "Try again"]],
};

function OrderCard({ o, mayManage }: { o: Row; mayManage: boolean }) {
  const act = useAction();
  const [track, setTrack] = useState({ trackingNumber: o.trackingNumber ?? "", carrier: o.carrier ?? "", externalOrderId: o.externalOrderId ?? "" });
  const move = (status: string) => void act.run("PATCH", `/orders/${o.id}`, { status, ...(track.trackingNumber ? { trackingNumber: track.trackingNumber } : {}), ...(track.carrier ? { carrier: track.carrier } : {}), ...(track.externalOrderId ? { externalOrderId: track.externalOrderId } : {}), ...(status === "REJECTED" ? { rejectionReason: "Rejected by the supplier" } : {}) }, "Updated.");
  return (
    <li className="rounded-card border border-hairline p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="t-body min-w-0 flex-1 font-semibold">{o.supplier.name} · order {o.orderId.slice(0, 8).toUpperCase()}</span>
        <StatusBadge status={o.status} />{o.manual ? <Badge tone="grey">Placed by hand</Badge> : <Badge tone="pink">Through the supplier's API</Badge>}
      </div>
      <ul className="t-meta mt-1 text-ink-600">{o.items.map((i, n) => <li key={n}>{i.qty} × {i.title}</li>)}</ul>
      <p className="t-meta mt-1 text-ink-600">Supplier cost {money(o.costMinor, o.currency ?? "GHS")} · ordered {when(o.submittedAt)}{o.shippedAt ? ` · shipped ${when(o.shippedAt)}` : ""}{o.deliveredAt ? ` · delivered ${when(o.deliveredAt)}` : ""}</p>
      {o.trackingNumber ? <p className="t-meta">Tracking {o.trackingUrl ? <a href={o.trackingUrl} target="_blank" rel="noreferrer noopener" className="text-pink underline">{o.trackingNumber}</a> : o.trackingNumber}{o.carrier ? ` (${o.carrier})` : ""}</p> : null}
      {o.shipments && o.shipments.length > 0 ? (
        <ul aria-label="Parcels" className="t-meta mt-1 space-y-0.5">
          {o.shipments.map((p) => (
            <li key={p.id}>Parcel {p.trackingUrl?.startsWith("https://") ? <a href={p.trackingUrl} target="_blank" rel="noreferrer noopener" className="text-pink underline">{p.trackingNumber}</a> : p.trackingNumber}{p.carrier ? ` (${p.carrier})` : ""} · {label(p.status)}{p.estimatedDelivery && p.status !== "DELIVERED" ? ` · supplier estimate ${new Date(p.estimatedDelivery).toLocaleDateString()}` : ""}</li>
          ))}
        </ul>
      ) : null}
      {!o.manual && o.lastSyncedAt ? <p className="t-meta text-ink-600">Status last checked with the supplier {when(o.lastSyncedAt)}</p> : null}
      {o.rejectionReason ? <p className="t-meta text-mall">{o.rejectionReason}</p> : null}
      {mayManage && !["DELIVERED", "CANCELLED", "REJECTED"].includes(o.status) ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <input aria-label="Supplier order reference" placeholder="Supplier's order number" value={track.externalOrderId} onChange={(e) => setTrack({ ...track, externalOrderId: e.target.value })} className={`${inputCls} w-44`} />
            <input aria-label="Tracking number" placeholder="Tracking number" value={track.trackingNumber} onChange={(e) => setTrack({ ...track, trackingNumber: e.target.value })} className={`${inputCls} w-40`} />
            <input aria-label="Carrier" placeholder="Carrier" value={track.carrier} onChange={(e) => setTrack({ ...track, carrier: e.target.value })} className={`${inputCls} w-32`} />
          </div>
          <div className="flex flex-wrap gap-2">
            {!o.manual && o.status === "PENDING" ? <Btn disabled={act.busy} onClick={() => void act.run("POST", `/orders/${o.id}/submit`, undefined, "Order placed with the supplier.")}>Place order with supplier</Btn> : null}
            {!o.manual && o.externalOrderId ? <Btn kind="ghost" disabled={act.busy} onClick={() => void act.run("POST", `/orders/${o.id}/sync`, undefined, "Status and tracking refreshed.")}>Refresh from supplier</Btn> : null}
            {(NEXT[o.status] ?? []).map(([to, text]) => <Btn key={to} kind="ghost" disabled={act.busy} onClick={() => move(to)}>{text}</Btn>)}
            {o.status === "PENDING" || o.status === "SUBMITTED" ? <Btn kind="danger" disabled={act.busy} onClick={() => move("CANCELLED")}>Cancel</Btn> : null}
          </div>
          <Note note={act.note} />
        </div>
      ) : null}
    </li>
  );
}

function Prepare() {
  const act = useAction();
  const [id, setId] = useState("");
  const ok = /^[0-9a-f-]{36}$/i.test(id.trim());
  return (
    <Card title="Prepare supplier orders for a customer order">
      <p className="t-meta mb-2 text-ink-600">Paste a customer order's full id. Supplier orders are only created for paid orders, one per supplier, and creating them twice never orders anything twice.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Customer order id" placeholder="Customer order id" value={id} onChange={(e) => setId(e.target.value)} className={`${inputCls} w-80 max-w-full font-mono`} />
        <Btn disabled={!ok || act.busy} onClick={() => void act.run("POST", "/orders/prepare", { orderId: id.trim() }, "Supplier orders are ready below.")}>Create supplier orders</Btn>
      </div>
      <Note note={act.note} />
    </Card>
  );
}

export function SourcingOrders() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "shipments" ? "shipments" : "orders";
  const status = params.get("status") ?? "";
  const mayManage = useCan("sourcing:manage");
  const list = usePagedList<Row>("sourcing/orders", { status: tab === "orders" ? status : "", shipped: tab === "shipments" ? "yes" : "" });
  return (
    <>
      <Tabs tabs={[["orders", "Supplier orders"], ["shipments", "Supplier shipments"]]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === "orders" && mayManage ? <Prepare /> : null}
      {tab === "orders" ? (
        <div className="space-y-0.5"><label htmlFor="os" className="t-meta block font-semibold">Show</label>
          <select id="os" value={status} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {}, { replace: true })} className={inputCls}><option value="">All supplier orders</option>{["PENDING", "SUBMITTED", "CONFIRMED", "SHIPPED", "DELIVERED", "REJECTED", "CANCELLED", "FAILED"].map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}</select></div>
      ) : null}
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {!list.data ? <Loading /> : list.data.items.length === 0 ? (
        <Card><p className="t-body text-ink-600">{tab === "orders" ? "No supplier orders yet. They are created from paid customer orders that contain sourced products." : "Nothing has shipped from a supplier yet."}</p></Card>
      ) : <ul className="space-y-2">{list.data.items.map((o) => <OrderCard key={o.id} o={o} mayManage={mayManage} />)}</ul>}
      <Pager data={list.data} noun="supplier orders" onPage={list.setPage} />
      <Card><p className="t-meta text-ink-600">Delivery times shown to customers come only from a supplier's own shipping quote. Where a supplier gives none, no date is promised.</p></Card>
    </>
  );
}
