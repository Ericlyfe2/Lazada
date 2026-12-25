import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DELIVERY_NEXT, DELIVERY_STATUS_LABELS, IN_TRANSIT, type CourierJob, type DeliveryStatus } from "@lazaada/shared";
import { api, ApiError } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { EmptyState, ErrorCard } from "../../components/ui/States";

const ACTION: Partial<Record<DeliveryStatus, string>> = { PICKED_UP: "I've picked it up", ON_THE_WAY: "I'm on the way", ARRIVED: "I've arrived", FAILED: "Couldn't deliver" };

/**
 * Sends this phone's position every few seconds while switched on. A web page can only do this while it is open and
 * on screen, which the delivery person is told.
 */
function useSharing(on: boolean): { sentAt: Date | null; problem: string } {
  const [sentAt, setSentAt] = useState<Date | null>(null);
  const [problem, setProblem] = useState("");
  const last = useRef<{ lat: number; lng: number } | null>(null);
  const sentMs = useRef(0);
  useEffect(() => {
    if (!on) return;
    if (!navigator.geolocation) {
      setProblem("This browser cannot share a location.");
      return;
    }
    const send = () => {
      const here = last.current;
      if (!here || Date.now() - sentMs.current < 8000) return;
      sentMs.current = Date.now();
      api<{ tracked: number }>("/courier/location", { method: "POST", body: here }).then(
        () => { setSentAt(new Date()); setProblem(""); },
        (e: unknown) => setProblem(e instanceof ApiError ? e.message : "Your position could not be sent. Check your signal."),
      );
    };
    const watch = navigator.geolocation.watchPosition(
      (p) => { last.current = { lat: p.coords.latitude, lng: p.coords.longitude }; send(); },
      () => setProblem("Location is off. Allow location for this site in your browser."),
      { enableHighAccuracy: true, maximumAge: 5000 },
    );
    // a phone that is standing still reports nothing new, so repeat the last position
    const again = window.setInterval(send, 15_000);
    return () => { navigator.geolocation.clearWatch(watch); window.clearInterval(again); };
  }, [on]);
  return { sentAt, problem };
}

const directions = (job: CourierJob): string => {
  const to = job.destination ? `${job.destination.lat},${job.destination.lng}` : job.address ? [job.address.line1, job.address.city, job.address.region, job.address.postalCode].join(", ") : "";
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(to)}`;
};

function Job({ job, onStep, busy }: { job: CourierJob; onStep: (status: DeliveryStatus, extra?: { code?: string; note?: string }) => void; busy: boolean }) {
  const [code, setCode] = useState("");
  const next = DELIVERY_NEXT[job.status];
  const a = job.address;
  return (
    <li className="space-y-2 rounded-card bg-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="t-title">Order {job.orderNumber}</p>
          <p className="t-meta text-ink-600">Collect from {job.seller}, {job.pickupCity}</p>
        </div>
        <span className="t-badge rounded-badge bg-pink-soft px-1.5 py-0.5 text-pink">{DELIVERY_STATUS_LABELS[job.status]}</span>
      </div>
      <ul className="t-body">{job.items.map((i, n) => <li key={n}>{i.qty}× {i.title}</li>)}</ul>
      {a ? (
        <div className="rounded-card bg-surface-alt p-2">
          <p className="t-body font-semibold">{a.name}</p>
          <p className="t-meta text-ink-600">{[a.line1, a.line2, a.city, `${a.region} ${a.postalCode ?? ""}`].filter(Boolean).join(", ")}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <a href={`tel:${a.phone.replace(/[^\d+]/g, "")}`} className="rounded-pill border border-pink px-4 py-1.5 t-body font-semibold text-pink">Call customer</a>
            <a href={directions(job)} target="_blank" rel="noopener noreferrer" className="rounded-pill border border-pink px-4 py-1.5 t-body font-semibold text-pink">Directions{job.destination ? " to their pin" : ""}</a>
          </div>
        </div>
      ) : null}
      {job.collect ? (
        <p className="t-body rounded-card bg-[#fff4d6] p-2 font-semibold text-[#6b4e00]">
          Pay on delivery: collect {job.collect}{job.parcelsInOrder > 1 ? ` for the whole order (${job.parcelsInOrder} parcels; collect it once)` : ""}.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {next.filter((s) => ACTION[s]).map((s) => (
          <button key={s} type="button" disabled={busy}
            onClick={() => {
              if (s !== "FAILED") return onStep(s);
              const note = window.prompt("Why couldn't you deliver it?")?.trim();
              if (note) onStep(s, { note });
            }}
            className={`rounded-pill px-4 py-2 t-body font-semibold disabled:opacity-60 ${s === "FAILED" ? "border border-mall text-mall" : "bg-pink text-white"}`}>{ACTION[s]}</button>
        ))}
      </div>
      {next.includes("DELIVERED") ? (
        <form onSubmit={(e) => { e.preventDefault(); onStep("DELIVERED", { code }); }} className="flex flex-wrap items-end gap-2 border-t border-hairline pt-2">
          <label className="t-meta font-semibold text-ink-600">
            Customer's 4-digit code
            <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" autoComplete="off" className="t-title mt-1 block w-28 rounded-badge border border-hairline px-2 py-1 text-center tracking-[0.3em]" />
          </label>
          <button type="submit" disabled={busy || code.length !== 4} className="rounded-pill bg-[#0c7a46] px-4 py-2 t-body font-semibold text-white disabled:opacity-50">Complete delivery</button>
        </form>
      ) : null}
    </li>
  );
}

export function CourierPage() {
  useDocumentTitle("My deliveries");
  const qc = useQueryClient();
  const { user } = useAuth();
  const key = ["courier", user?.id, "jobs"];
  const q = useQuery({ queryKey: key, queryFn: () => api<{ items: CourierJob[] }>("/courier/jobs"), refetchInterval: 15_000, retry: false });
  const jobs = q.data?.items ?? [];
  const carrying = jobs.some((j) => IN_TRANSIT.includes(j.status));
  const [wanted, setWanted] = useState(false);
  // nothing is shared unless a parcel is actually out
  const sharing = wanted && carrying;
  const { sentAt, problem } = useSharing(sharing);
  const step = useMutation({
    mutationFn: (v: { id: string; status: DeliveryStatus; code?: string; note?: string }) =>
      api<{ items: CourierJob[] }>(`/courier/jobs/${v.id}/status`, { method: "POST", body: { status: v.status, ...(v.code ? { code: v.code } : {}), ...(v.note ? { note: v.note } : {}) } }),
    onSuccess: (data, v) => {
      qc.setQueryData(key, data);
      if (v.status === "PICKED_UP") setWanted(true);
    },
  });

  if (q.error instanceof ApiError && q.error.status === 403) return <EmptyState title="This account isn't set up as a delivery person." action={{ label: "Go home", to: "/" }} />;
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;

  return (
    <div className="mx-auto w-full max-w-2xl space-y-3 p-2 md:p-4">
      <h1 className="t-display">My deliveries</h1>
      {carrying ? (
        <div className="rounded-card bg-surface p-3">
          <label className="t-body flex items-center justify-between gap-3 font-semibold">
            Share my location with the customer
            <input type="checkbox" checked={wanted} onChange={(e) => setWanted(e.target.checked)} className="h-5 w-5 accent-[var(--brand-pink)]" />
          </label>
          <p className="t-meta mt-1 text-ink-600" aria-live="polite">
            {sharing ? (sentAt ? `Sharing. Last sent at ${sentAt.toLocaleTimeString("en-US")}.` : "Sharing: waiting for your position…") : "Off. The customer cannot see where you are."}
          </p>
          <p className="t-meta text-ink-400">Keep this screen open while you deliver; it cannot send from the background.</p>
          {problem ? <p role="alert" className="t-meta text-mall">{problem}</p> : null}
        </div>
      ) : null}
      {step.isError ? <p role="alert" className="t-body rounded-card bg-surface p-3 text-mall">{step.error.message}</p> : null}
      {q.data && jobs.length === 0 ? <EmptyState title="No parcels to deliver right now." /> : null}
      <ul className="space-y-3">
        {jobs.map((j) => <Job key={j.id} job={j} busy={step.isPending} onStep={(status, extra) => step.mutate({ id: j.id, status, ...extra })} />)}
      </ul>
    </div>
  );
}
