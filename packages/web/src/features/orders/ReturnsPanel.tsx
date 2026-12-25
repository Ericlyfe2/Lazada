import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RETURN_REASONS, RETURN_REASON_LABELS, STATUS_LABELS, type MyReturnsPayload, type ReturnReason } from "@lazaada/shared";
import { api } from "../../lib/api";
import { noPhoto } from "../../lib/imageFallback";
import { useMyReturns } from "../../lib/mine";
import { Icon } from "../../components/ui/Icon";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";
import { useToast } from "../../components/ui/Toast";

const number = (orderId: string): string => orderId.slice(0, 8).toUpperCase();
const day = (iso: string): string => new Date(iso).toLocaleDateString();

/** Return requests, what can still be sent back, and refunds staff have recorded. */
export function ReturnsPanel() {
  const q = useMyReturns();
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load your returns." />;
  if (!q.data) return <div className="p-2" aria-hidden="true"><div className="skeleton h-28 rounded-card" /></div>;
  const { requests, eligible, returned, refunds } = q.data;
  if (requests.length + eligible.length + returned.length + refunds.length === 0) {
    return <EmptyState title="You have no returns." body="Once a parcel is delivered, you can ask to send something back from here." action={{ label: "See my orders", to: "/orders" }} />;
  }
  return (
    <div className="grid items-start gap-2 pt-2 lg:grid-cols-2 lg:px-2">
      {requests.length > 0 ? (
        <Section className="p-3">
          <h2 className="t-title">Your requests</h2>
          <ul className="divide-y divide-hairline" aria-label="Your return requests">
            {requests.map((r) => (
              <li key={r.conversationId}>
                <Link to={`/support?c=${r.conversationId}`} className="flex items-center justify-between gap-2 py-3 hover:text-pink">
                  <span className="min-w-0"><span className="t-body block font-semibold">Order {number(r.orderId)}</span><span className="t-meta text-ink-600">{r.reference} · asked {day(r.createdAt)}</span></span>
                  <span className="t-meta flex shrink-0 items-center gap-1 font-semibold">{r.status === "WAITING_CUSTOMER" ? "Reply needed from you" : STATUS_LABELS[r.status]}<Icon name="chevron" size={14} /></span>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {eligible.length > 0 ? (
        <Section className="p-3">
          <h2 className="t-title">Send something back</h2>
          <p className="t-meta text-ink-600">Our team answers each request and tells you what happens next. <Link to="/returns" className="underline underline-offset-2">What can be returned</Link></p>
          <ul className="divide-y divide-hairline" aria-label="Orders you can ask to return">{eligible.map((o) => <Eligible key={o.orderId} order={o} />)}</ul>
        </Section>
      ) : null}
      {returned.length > 0 ? (
        <Section className="p-3">
          <h2 className="t-title">Parcels marked as returned</h2>
          <ul className="divide-y divide-hairline">
            {returned.map((r) => <li key={r.orderId + r.seller} className="t-body flex justify-between gap-2 py-2"><span>Order {number(r.orderId)} · {r.seller}</span><span className="t-meta text-ink-600">{day(r.at)}</span></li>)}
          </ul>
        </Section>
      ) : null}
      {refunds.length > 0 ? (
        <Section className="p-3">
          <h2 className="t-title">Refunds</h2>
          <ul className="divide-y divide-hairline" aria-label="Your refunds">
            {refunds.map((r) => <li key={r.id} className="t-body flex justify-between gap-2 py-2"><span>Order {number(r.orderId)}<span className="block t-meta text-ink-600">Recorded {day(r.at)}</span></span><span className="font-semibold">{r.amount.formatted}</span></li>)}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

function Eligible({ order }: { order: MyReturnsPayload["eligible"][number] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<ReturnReason | "">("");
  const [details, setDetails] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api<{ reference: string }>(`/orders/${order.orderId}/return-request`, { method: "POST", body: { reason, details } }),
    onSuccess: (r) => {
      toast(`Request ${r.reference} sent.`, "success");
      void qc.invalidateQueries({ queryKey: ["support"] });
    },
    onError: (e) => setProblem(e.message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["returns"] }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!reason) return setProblem("Choose a reason.");
    if (!details.trim()) return setProblem("Tell us what is wrong, and which item if there are several.");
    setProblem(null);
    send.mutate();
  };
  return (
    <li className="py-3" data-testid="can-return">
      <div className="flex items-center gap-2">
        {order.items.slice(0, 3).map((i, n) => (i.imageUrl ? <img key={n} src={i.imageUrl} alt="" loading="lazy" onError={noPhoto} className="h-12 w-12 shrink-0 rounded-badge bg-surface-alt object-cover" /> : null))}
        <div className="min-w-0 flex-1">
          <p className="t-body line-clamp-2">{order.items.map((i) => i.title).join(", ")}</p>
          <p className="t-meta text-ink-600">Order {number(order.orderId)} · {day(order.placedAt)}</p>
        </div>
        {!asking ? <button type="button" onClick={() => setAsking(true)} className="shrink-0 rounded-pill border border-hairline px-3 py-1.5 t-meta font-semibold hover:border-pink/50 hover:text-pink">Ask to return</button> : null}
      </div>
      {asking ? (
        <form onSubmit={submit} className="mt-2 space-y-2" aria-label={`Return request for order ${number(order.orderId)}`}>
          <select value={reason} onChange={(e) => setReason(e.target.value as ReturnReason)} aria-label="Reason" className="w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body">
            <option value="" disabled>Choose a reason</option>
            {RETURN_REASONS.map((r) => <option key={r} value={r}>{RETURN_REASON_LABELS[r]}</option>)}
          </select>
          <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={2000} rows={3} aria-label="What is wrong" placeholder="Which item, and what is wrong with it" className="w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body" />
          {problem ? <p role="alert" className="t-meta text-mall">{problem}</p> : null}
          <div className="flex gap-2">
            <button type="submit" disabled={send.isPending} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-60">{send.isPending ? "Sending…" : "Send request"}</button>
            <button type="button" onClick={() => setAsking(false)} className="rounded-pill border border-hairline px-4 py-2 t-body">Not now</button>
          </div>
        </form>
      ) : null}
    </li>
  );
}
