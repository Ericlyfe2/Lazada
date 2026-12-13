import { useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DELIVERY_NEXT, DELIVERY_STATUS_LABELS, type AdminCourier, type AdminDeliveryRow, type DeliveryStatus } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Pager, inputCls } from "./cells";
import { useAdminList, useCan, usePagedList } from "./hooks";
import { Tabs } from "./sourcing/common";

const VIEWS: [string, string][] = [["waiting", "To assign"], ["active", "Under way"], ["done", "Finished"]];
const STEP: Partial<Record<DeliveryStatus, string>> = { PICKED_UP: "Picked up", ON_THE_WAY: "On the way", ARRIVED: "Arrived", DELIVERED: "Mark delivered", FAILED: "Failed", CANCELLED: "Cancel delivery" };
const primary = "rounded-pill bg-pink px-4 py-1.5 t-body font-semibold text-white disabled:opacity-60";
const ghost = "rounded-pill border border-pink px-3 py-1 t-meta font-semibold text-pink disabled:opacity-60";

function useWrite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { method: "POST" | "PUT" | "PATCH"; path: string; body: object }) => api(`/admin/${v.path}`, { method: v.method, body: v.body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
}

function Assign({ row, couriers }: { row: AdminDeliveryRow; couriers: AdminCourier[] }) {
  const write = useWrite();
  const [service, setService] = useState<"RIDER" | "BOLT">("RIDER");
  const [courierId, setCourierId] = useState("");
  const [bolt, setBolt] = useState({ riderName: "", riderPhone: "", vehicle: "", plate: "", trackingUrl: "" });
  const field = (name: keyof typeof bolt, label: string, required = false) => (
    <input aria-label={`${label} for order ${row.orderNumber}`} placeholder={label} required={required} value={bolt[name]}
      onChange={(e) => setBolt({ ...bolt, [name]: e.target.value })} className={`${inputCls} w-full min-w-0 bg-surface`} />
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const extras = Object.fromEntries(Object.entries({ vehicle: bolt.vehicle, plate: bolt.plate, trackingUrl: bolt.trackingUrl }).filter(([, v]) => v.trim()));
    const body = service === "RIDER" ? { service, courierId } : { service, riderName: bolt.riderName, riderPhone: bolt.riderPhone, ...extras };
    write.mutate({ method: "PUT", path: `shipments/${row.shipmentId}/delivery`, body });
  };
  return (
    <form onSubmit={submit} className="space-y-2 border-t border-hairline pt-2">
      <div className="flex flex-wrap gap-2">
        <select aria-label={`Delivery service for order ${row.orderNumber}`} value={service} onChange={(e) => setService(e.target.value as "RIDER" | "BOLT")} className={`${inputCls} w-full bg-surface sm:w-auto`}>
          <option value="RIDER">Our delivery person</option>
          <option value="BOLT">Bolt rider</option>
        </select>
        {service === "RIDER" ? (
          <select aria-label={`Delivery person for order ${row.orderNumber}`} required value={courierId} onChange={(e) => setCourierId(e.target.value)} className={`${inputCls} w-full min-w-0 bg-surface sm:w-auto sm:flex-1`}>
            <option value="">Choose who delivers…</option>
            {couriers.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{[c.name, c.contact === c.name ? "" : c.contact, c.vehicle, `${c.openJobs} open`].filter(Boolean).join(" · ")}</option>)}
          </select>
        ) : null}
      </div>
      {service === "BOLT" ? (
        <>
          <p className="t-meta text-ink-600">Book the ride in the Bolt app, then copy its rider details here.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {field("riderName", "Rider name", true)}
            {field("riderPhone", "Rider phone", true)}
            {field("vehicle", "Vehicle")}
            {field("plate", "Plate number")}
            <div className="sm:col-span-2">{field("trackingUrl", "Bolt trip link (https://…)")}</div>
          </div>
        </>
      ) : null}
      <button type="submit" disabled={write.isPending} className={primary}>Assign</button>
      {write.isError ? <p role="alert" className="t-meta text-mall">{write.error.message}</p> : null}
    </form>
  );
}

function Row({ row, couriers, mayManage }: { row: AdminDeliveryRow; couriers: AdminCourier[]; mayManage: boolean }) {
  const write = useWrite();
  const d = row.delivery;
  const open = row.shipmentStatus === "PROCESSING" || row.shipmentStatus === "SHIPPED";
  const assignable = open && (!d || d.status === "FAILED" || d.status === "CANCELLED");
  const moves = d && open ? DELIVERY_NEXT[d.status] : [];
  return (
    <li className="space-y-2 rounded-card bg-surface p-3">
      <div className="flex justify-between gap-2">
        <p className="t-body font-semibold">Order {row.orderNumber} · {row.customer}</p>
        <span className="t-badge self-start rounded-badge bg-surface-alt px-1.5 py-0.5 text-ink-600">{row.shipmentStatus}</span>
      </div>
      <p className="t-meta text-ink-600">{row.seller} → {row.address || "no address"} · {new Date(row.placedAt).toLocaleString()}</p>
      {d ? (
        <p className="t-body">
          <span className="font-semibold">{DELIVERY_STATUS_LABELS[d.status]}</span> · {d.service === "BOLT" ? "Bolt" : "Own"}: {d.person.name}
          {d.person.phone ? ` · ${d.person.phone}` : ""}{d.lastSeenAt ? ` · last seen ${new Date(d.lastSeenAt).toLocaleTimeString()}` : ""}
          {d.trackingUrl ? <> · <a href={d.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline">trip link</a></> : null}
        </p>
      ) : null}
      {mayManage && d && moves.length ? (
        <div className="flex flex-wrap gap-2">
          {moves.map((s) => (
            <button key={s} type="button" disabled={write.isPending} className={ghost}
              onClick={() => write.mutate({ method: "POST", path: `deliveries/${d.id}/status`, body: { status: s } })}>{STEP[s]}</button>
          ))}
        </div>
      ) : null}
      {write.isError ? <p role="alert" className="t-meta text-mall">{write.error.message}</p> : null}
      {mayManage && assignable ? <Assign row={row} couriers={couriers} /> : null}
    </li>
  );
}

/** Folded away by default, so the parcels are what you see first; open when there is nobody to give them to. */
function Couriers({ couriers, loaded, mayManage }: { couriers: AdminCourier[]; loaded: boolean; mayManage: boolean }) {
  const [open, setOpen] = useState(false);
  const shown = open || (loaded && couriers.length === 0);
  const write = useWrite();
  const empty = { identifier: "", vehicle: "", plate: "" };
  const [form, setForm] = useState(empty);
  const set = (k: keyof typeof empty) => (e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const add = (e: FormEvent) => {
    e.preventDefault();
    const body = { identifier: form.identifier, vehicle: form.vehicle, ...(form.plate.trim() ? { plate: form.plate } : {}) };
    write.mutate({ method: "POST", path: "couriers", body }, { onSuccess: () => { setForm(empty); setOpen(true); } });
  };
  return (
    <section className="space-y-2 rounded-card bg-surface p-3">
      <h2 className="t-title">
        <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)} className="flex w-full items-center justify-between gap-2 text-left">
          <span>Delivery people ({couriers.filter((c) => c.active).length})</span>
          <span className="t-meta font-semibold text-pink">{shown ? "Hide" : "Show and add"}</span>
        </button>
      </h2>
      {!shown ? null : couriers.length === 0 ? <p className="t-body text-ink-600">None yet. Ask them to register an account, then add it here.</p> : (
        <ul className="divide-y divide-hairline">
          {couriers.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <span className="t-body font-semibold">{c.name}</span>
                <span className="t-meta block truncate text-ink-600">{[c.contact === c.name ? "" : c.contact, c.vehicle, c.plate, `${c.openJobs} open`].filter(Boolean).join(" · ")}</span>
              </span>
              {mayManage ? (
                <button type="button" disabled={write.isPending} className={ghost}
                  onClick={() => write.mutate({ method: "PATCH", path: `couriers/${c.id}`, body: { active: !c.active } })}>{c.active ? "Switch off" : "Switch on"}</button>
              ) : <span className="t-meta">{c.active ? "Active" : "Off"}</span>}
            </li>
          ))}
        </ul>
      )}
      {mayManage && shown ? (
        <form onSubmit={add} className="grid gap-2 border-t border-hairline pt-2 sm:grid-cols-4">
          <input aria-label="Delivery person's account email or mobile" placeholder="Account email or mobile" required value={form.identifier} onChange={set("identifier")} className={`${inputCls} min-w-0 bg-surface`} />
          <input aria-label="Vehicle" placeholder="Vehicle, e.g. Motorbike" required value={form.vehicle} onChange={set("vehicle")} className={`${inputCls} min-w-0 bg-surface`} />
          <input aria-label="Plate" placeholder="Plate (optional)" value={form.plate} onChange={set("plate")} className={`${inputCls} min-w-0 bg-surface`} />
          <button type="submit" disabled={write.isPending} className={primary}>Add delivery person</button>
        </form>
      ) : null}
      {write.isError ? <p role="alert" className="t-meta text-mall">{write.error.message}</p> : null}
    </section>
  );
}

export function AdminDeliveries() {
  const mayManage = useCan("orders:manage");
  const [view, setView] = useState("waiting");
  const list = usePagedList<AdminDeliveryRow>("deliveries", { view });
  const couriers = useAdminList<AdminCourier>("couriers");
  const people = couriers.data?.items ?? [];
  return (
    <>
      <Couriers couriers={people} loaded={couriers.isSuccess} mayManage={mayManage} />
      <Tabs tabs={VIEWS} value={view} onChange={setView} />
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data?.items.length === 0 ? <p className="t-body p-3 text-center text-ink-600">No parcels here.</p> : null}
      <ul className="space-y-2">
        {list.data?.items.map((row) => <Row key={row.shipmentId} row={row} couriers={people} mayManage={mayManage} />)}
      </ul>
      <Pager data={list.data} noun="parcels" onPage={list.setPage} />
    </>
  );
}
