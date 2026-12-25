import { useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DELIVERY_STATUS_LABELS, IN_TRANSIT, type DeliveryStatus, type OrderTracking, type TrackedParcel } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { EmptyState, ErrorCard } from "../../components/ui/States";
import { Icon } from "../../components/ui/Icon";
import { LiveMap, type Marker } from "../../components/ui/LiveMap";

const STEPS: DeliveryStatus[] = ["ASSIGNED", "PICKED_UP", "ON_THE_WAY", "ARRIVED", "DELIVERED"];
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const active = (s: DeliveryStatus) => s === "ASSIGNED" || IN_TRANSIT.includes(s);

/** What to say when nobody has been given the parcel yet. */
const WITHOUT: Record<string, string> = {
  PROCESSING: "Being prepared. A delivery person has not been assigned yet.",
  SHIPPED: "On its way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  RETURNED: "Returned",
};

function Parcel({ parcel }: { parcel: TrackedParcel }) {
  const d = parcel.delivery;
  const reached = d ? STEPS.indexOf(d.status) : -1;
  const out = Boolean(d && IN_TRANSIT.includes(d.status));
  const markers: Marker[] = [];
  if (d?.location) markers.push({ kind: "rider", label: `${d.person.name}'s position`, lat: d.location.lat, lng: d.location.lng });
  if (d?.destination) markers.push({ kind: "home", label: "Your drop-off pin", ...d.destination });

  return (
    <section aria-label={`Parcel from ${parcel.seller}`} className="space-y-3 rounded-card bg-surface p-3 md:p-4">
      <div>
        <p className="t-meta text-ink-600">From {parcel.seller}</p>
        <h2 className="t-title" aria-live="polite">{d ? DELIVERY_STATUS_LABELS[d.status] : (WITHOUT[parcel.status] ?? parcel.status)}</h2>
        <p className="t-meta text-ink-600">{parcel.items.join(", ")}</p>
      </div>

      {d && reached >= 0 ? (
        <ol aria-label="Progress" className="flex gap-1">
          {STEPS.map((s, i) => (
            <li key={s} className="flex-1" aria-current={i === reached ? "step" : undefined}>
              <span className={`block h-1.5 rounded-pill ${i <= reached ? "bg-pink" : "bg-hairline"}`} />
              <span className="sr-only">{DELIVERY_STATUS_LABELS[s]}{i <= reached ? " (done)" : ""}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {out && d?.etaMinutes ? (
        <p className="t-body"><span className="font-semibold">About {d.etaMinutes} min away</span> <span className="text-ink-600">({d.distanceKm} km in a straight line; an estimate)</span></p>
      ) : null}
      {d && active(d.status) && markers.length ? <LiveMap markers={markers} label="Delivery map" /> : null}
      {d?.location ? <p className="t-meta text-ink-600">Position updated at {clock(d.location.at)}</p> : null}
      {out && d?.service === "RIDER" && !d.location ? <p className="t-meta text-ink-600">Waiting for your delivery person to share their position.</p> : null}

      {d && d.status !== "CANCELLED" ? (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-hairline p-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-pink-soft text-pink" aria-hidden="true"><Icon name="user" /></span>
          <div className="min-w-0 flex-1">
            <p className="t-body font-semibold">{d.person.name} {d.service === "BOLT" ? <span className="t-badge ml-1 rounded-badge bg-[#e6f6ee] px-1.5 py-0.5 text-[#0c7a46]">Bolt</span> : null}</p>
            <p className="t-meta text-ink-600">{[d.person.vehicle, d.person.plate].filter(Boolean).join(" · ") || "Delivery person"}</p>
          </div>
          {active(d.status) && d.person.phone ? <a href={`tel:${d.person.phone.replace(/[^\d+]/g, "")}`} className="rounded-pill border border-pink px-4 py-1.5 t-body font-semibold text-pink">Call</a> : null}
          {active(d.status) && d.trackingUrl ? <a href={d.trackingUrl} target="_blank" rel="noopener noreferrer" className="rounded-pill bg-pink px-4 py-1.5 t-body font-semibold text-white">Open Bolt trip</a> : null}
        </div>
      ) : null}

      {d?.code ? (
        <div className="rounded-card bg-pink-soft p-3 text-center">
          <p className="t-meta text-ink-600">Delivery code. Give it only when the parcel is in your hands.</p>
          <p data-testid="delivery-code" className="text-3xl font-bold tracking-[0.4em] text-pink">{d.code}</p>
        </div>
      ) : null}

      {d && d.events.length ? (
        <ul className="t-meta space-y-1 text-ink-600">
          {[...d.events].reverse().map((e, i) => (
            <li key={`${e.at}${i}`} className="flex justify-between gap-2">
              <span>{DELIVERY_STATUS_LABELS[e.status]}{e.note ? ` — ${e.note}` : ""}</span>
              <time dateTime={e.at}>{new Date(e.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function TrackingPage() {
  useDocumentTitle("Track your order");
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const { user } = useAuth();
  const key = ["tracking", user?.id, id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<OrderTracking>(`/orders/${id}/tracking`),
    // quick while a parcel is moving, slow while waiting for someone to take it, not at all once it is over
    refetchInterval: (query) => {
      const parcels = (query.state.data as OrderTracking | undefined)?.parcels ?? [];
      if (parcels.some((p) => p.delivery && active(p.delivery.status))) return 5000;
      return parcels.some((p) => p.status === "PROCESSING" || p.status === "SHIPPED") ? 30_000 : false;
    },
  });
  const [problem, setProblem] = useState("");
  const pin = useMutation({
    mutationFn: (point: { lat: number; lng: number } | null) => api<OrderTracking>(`/orders/${id}/drop-off`, point ? { method: "PUT", body: point } : { method: "DELETE" }),
    onSuccess: (data) => qc.setQueryData(key, data),
  });
  const pinHere = () => {
    setProblem("");
    if (!navigator.geolocation) return setProblem("This browser cannot share a location.");
    navigator.geolocation.getCurrentPosition(
      (p) => pin.mutate({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => setProblem("Your location was not shared. Allow location for this site and try again."),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message={q.error.message} />;
  if (!q.data) return <div className="p-3"><div className="skeleton h-64 rounded-card" aria-hidden="true" /></div>;
  const t = q.data;
  if (t.parcels.length === 0) return <EmptyState title="There is nothing to track for this order." action={{ label: "My orders", to: "/orders" }} />;
  const waiting = t.parcels.some((p) => p.delivery && active(p.delivery.status));
  const pinned = t.parcels.some((p) => p.delivery?.destination);

  return (
    <div className="mx-auto w-full max-w-2xl space-y-3 p-2 md:p-4">
      <header>
        <h1 className="t-display">Track order {t.number}</h1>
        {t.address ? <p className="t-meta text-ink-600">To {t.address.name}, {t.address.line1}, {t.address.city}, {t.address.region} {t.address.postalCode}</p> : null}
        <Link to={`/support?order=${encodeURIComponent(id)}`} className="t-meta font-semibold text-pink underline underline-offset-2">Problem with this delivery? Contact support</Link>
      </header>
      {waiting ? (
        <div className="rounded-card bg-surface p-3">
          <p className="t-body">{pinned ? "Your drop-off pin is set." : "Help your delivery person find you: pin where you are standing now."}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={pin.isPending} onClick={pinHere} className="rounded-pill bg-pink px-4 py-1.5 t-body font-semibold text-white disabled:opacity-60">{pinned ? "Move pin to where I am" : "Pin my location"}</button>
            {pinned ? <button type="button" disabled={pin.isPending} onClick={() => pin.mutate(null)} className="rounded-pill border border-hairline px-4 py-1.5 t-body">Remove pin</button> : null}
          </div>
          {problem || pin.isError ? <p role="alert" className="t-meta mt-1 text-mall">{problem || pin.error?.message}</p> : null}
        </div>
      ) : null}
      {t.parcels.map((p) => <Parcel key={p.shipmentId} parcel={p} />)}
    </div>
  );
}
