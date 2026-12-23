import { Fragment, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  METHOD_LABELS,
  PAYMENT_PROVIDERS,
  PROVIDER_LABELS,
  can,
  type AdminPayment,
  type AdminPaymentAttempt,
  type AdminPaymentAttemptDetail,
  type AdminPaymentAttemptList,
  type AdminPaymentDetail,
  type AdminPaymentList,
  type FlashcoinAdminReport,
  type PaymentsSummary,
  type ProviderHealth,
  type ProviderStatusReport,
  type ReconciliationKind,
  type ReconciliationReport,
  type ZazapayAccount,
} from "@lazaada/shared";
import { api } from "../../lib/api";
import { downloadFile } from "../../lib/download";
import { usePhone } from "../../lib/useMediaQuery";
import { useAuth } from "../../providers/AuthProvider";
import { ErrorCard } from "../../components/ui/States";
import { Table, inputCls } from "./cells";
import { activeProviders, providerSummary } from "./compact";

const TAKE = 25;

type Tab = "records" | "attempts" | "reconciliation";
type Range = { from: string; to: string };

/** `from` and `to` as the API wants them (a bare day means the whole day), or nothing when empty. */
function rangeParams(range: Range, into: URLSearchParams): URLSearchParams {
  if (range.from) into.set("from", range.from);
  if (range.to) into.set("to", range.to);
  return into;
}

const KIND_LABELS: Record<ReconciliationKind, string> = {
  SUCCEEDED_NOT_APPLIED: "Provider paid, order not updated",
  PAID_WITHOUT_SUCCESS: "Marked paid, no provider payment",
  AMOUNT_MISMATCH: "Amount collected differs from amount due",
  NEEDS_REVIEW: "Late or wrong payment waiting for a decision",
  DUPLICATE_SUCCESS: "More than one successful payment",
  DUPLICATE_REFERENCE: "Reference used by more than one attempt",
  STALE_PENDING: "Attempt still open after its time ran out",
  UNPROCESSED_WEBHOOK: "Provider callback never finished",
  ORPHAN_WEBHOOK: "Provider callback matched no attempt",
  LEDGER_MISSING: "Verified payment missing from the ledger",
  LEDGER_AMOUNT_MISMATCH: "Ledger amount differs from the payment",
  REFUND_MISMATCH: "Refund records do not match the payment",
  MANUAL_ONLINE_PAID: "Online order marked paid by hand",
};

function DateRange({ range, onChange }: { range: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="t-meta text-ink-600" htmlFor="pay-from">From</label>
      <input id="pay-from" type="date" aria-label="From date" value={range.from} max={range.to || undefined} onChange={(e) => onChange({ ...range, from: e.target.value })} className={`${inputCls} w-auto bg-surface`} />
      <label className="t-meta text-ink-600" htmlFor="pay-to">To</label>
      <input id="pay-to" type="date" aria-label="To date" value={range.to} min={range.from || undefined} onChange={(e) => onChange({ ...range, to: e.target.value })} className={`${inputCls} w-auto bg-surface`} />
      {range.from || range.to ? (
        <button type="button" onClick={() => onChange({ from: "", to: "" })} className="t-meta rounded-pill border border-hairline px-3 py-1">All dates</button>
      ) : null}
    </div>
  );
}

function Figure({ label, value, note, tone = "" }: { label: string; value: string; note?: string; tone?: string }) {
  return (
    <div className="rounded-card border border-hairline bg-surface p-3">
      <p className="t-meta text-ink-600">{label}</p>
      <p className={`t-price tabular-nums ${tone}`}>{value}</p>
      {note ? <p className="t-meta mt-1 text-ink-600">{note}</p> : null}
    </div>
  );
}

/** Verified money, hand-recorded money and open attempts are separate numbers on purpose. */
function Overview({ range }: { range: Range }) {
  const key = rangeParams(range, new URLSearchParams()).toString();
  const q = useQuery({
    queryKey: ["admin", "payments-summary", key],
    queryFn: () => api<PaymentsSummary>(`/admin/payments/summary?${key}`),
    placeholderData: (prev) => prev,
  });
  const phone = usePhone();
  if (q.isError) return <ErrorCard message="Could not load the payments overview." onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-28 rounded-card" aria-hidden="true" />;
  const s = q.data;
  // a phone lists only providers that had attempts in the period; rows of zeros say nothing
  const rows = phone ? activeProviders(s.byProvider) : s.byProvider;
  return (
    <section aria-label="Payments overview" className="space-y-2">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <Figure label="Confirmed by a provider" value={`$${s.verifiedCollected}`} note="Money a payment provider confirmed" />
        <Figure label="Recorded by hand" value={`$${s.manuallyRecorded}`} note="Pay on delivery, or a manual entry. Not provider-confirmed." />
        <Figure label="Waiting on a provider" value={`$${s.initiatedPending.amount}`} note={`${s.initiatedPending.count} open attempt${s.initiatedPending.count === 1 ? "" : "s"}. Not collected yet.`} />
        <Figure label="Refunded" value={`$${s.refunded}`} note="From recorded refunds" />
        <Figure label="Record mismatches" value={String(s.discrepancies)} tone={s.discrepancies > 0 ? "text-mall" : "text-accent-green"} note={s.discrepancies > 0 ? "See the Reconciliation tab" : "Nothing to fix"} />
      </div>
      {rows.length === 0 ? (
        <p className="t-meta rounded-card border border-hairline bg-surface p-3 text-ink-600">No online payment attempts in this period.</p>
      ) : (
      <Table caption="Online payments by provider" head={["Provider", "Attempts", "Succeeded", "Failed", "Expired", "Open", "Collected"]}>
        {rows.map((p) => (
          <tr key={p.provider}>
            <td className="px-2">{p.label}</td>
            <td className="px-2 tabular-nums">{p.attempts}</td>
            <td className="px-2 tabular-nums">{p.succeeded}</td>
            <td className="px-2 tabular-nums">{p.failed}</td>
            <td className="px-2 tabular-nums">{p.expired}</td>
            <td className="px-2 tabular-nums">{p.pending}</td>
            <td className="px-2 tabular-nums">${p.collected}</td>
          </tr>
        ))}
      </Table>
      )}
    </section>
  );
}

function Reconciliation({ range }: { range: Range }) {
  const key = rangeParams(range, new URLSearchParams()).toString();
  const q = useQuery({
    queryKey: ["admin", "payments-reconciliation", key],
    queryFn: () => api<ReconciliationReport>(`/admin/payments/reconciliation?${key}`),
    placeholderData: (prev) => prev,
  });
  if (q.isError) return <ErrorCard message="Could not run the reconciliation." onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-40 rounded-card" aria-hidden="true" />;
  const r = q.data;
  return (
    <div className="space-y-2">
      <p className="t-meta text-ink-600" aria-live="polite">
        {r.total === 0 ? "No mismatches found between payment, attempt, callback, ledger and refund records." : `${r.total} mismatch${r.total === 1 ? "" : "es"} found.`}
        {r.truncated ? " Some lists were cut at 200 rows; narrow the dates to see the rest." : ""} Checked {new Date(r.generatedAt).toLocaleString()}. This page only reads records; it changes nothing.
      </p>
      {r.total > 0 ? (
        <Table caption="Reconciliation findings" head={["Severity", "Problem", "Order", "Attempt", "Amount", "What to check", "When"]}>
          {r.findings.map((f, i) => (
            <tr key={`${f.kind}-${f.orderId ?? ""}-${f.attemptId ?? ""}-${i}`}>
              <td className="px-2"><Badge tone={f.severity === "high" ? "bg-mall/10 text-mall" : f.severity === "medium" ? "bg-accent-orange/10 text-accent-orange" : "bg-surface-alt text-ink-600"}>{f.severity}</Badge></td>
              <td className="px-2">{KIND_LABELS[f.kind]}</td>
              <td className="px-2 font-mono text-xs">{f.orderId ? `${f.orderId.slice(0, 8)}…` : "—"}</td>
              <td className="px-2 font-mono text-xs">{f.attemptId ? `${f.attemptId.slice(0, 8)}…` : "—"}</td>
              <td className="px-2 tabular-nums">{f.amount ? `$${f.amount}` : "—"}</td>
              <td className="px-2">{f.detail}</td>
              <td className="px-2">{f.at ? new Date(f.at).toLocaleString() : "—"}</td>
            </tr>
          ))}
        </Table>
      ) : null}
    </div>
  );
}

/** What the verification column may say. Manual records are never shown as verified. */
function verificationLabel(p: AdminPayment): string {
  if (p.verified) return "Provider verified";
  if (p.paidAt) return "Recorded by hand";
  return "Not confirmed";
}

/** Colours for attempt and provider state. Never hides a failure behind a neutral tone. */
function statusTone(status: string): string {
  if (status === "SUCCEEDED") return "bg-accent-green/10 text-accent-green";
  if (status === "FAILED" || status === "REORGED") return "bg-mall/10 text-mall";
  if (status === "PENDING" || status === "REQUIRES_ACTION" || status === "CREATED") return "bg-accent-orange/10 text-accent-orange";
  return "bg-surface-alt text-ink-600";
}

function Badge({ children, tone }: { children: ReactNode; tone: string }) {
  return <span className={`inline-block rounded-pill px-2 py-0.5 t-badge font-semibold ${tone}`}>{children}</span>;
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
          <span className="font-semibold text-ink">{e.status}</span> · ${e.amount} · {e.source === "MANUAL" ? "recorded by hand" : "provider"}
          {e.reference ? ` · ref ${e.reference}` : ""}
          {e.recordedBy ? ` · ${e.recordedBy}` : ""} · {new Date(e.at).toLocaleString()}
        </li>
      ))}
    </ol>
  );
}

/** Provider availability and the exact reason a provider is not offered. */
function ProviderStrip() {
  const q = useQuery({
    queryKey: ["admin", "payment-providers"],
    queryFn: () => api<ProviderStatusReport>("/admin/payments/providers"),
    refetchInterval: 60_000,
  });
  const phone = usePhone();
  if (q.isError) return <ErrorCard message="Could not load provider status." onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-20 rounded-card" aria-hidden="true" />;
  const card = (p: ProviderHealth) => (
    <div key={p.provider} className="rounded-card border border-hairline bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="t-body font-semibold">{p.label}</p>
        <Badge tone={p.available ? "bg-accent-green/10 text-accent-green" : "bg-mall/10 text-mall"}>
          {p.available ? "Available" : p.configured ? "Off" : "Not configured"}
        </Badge>
      </div>
      <p className="t-meta mt-1 text-ink-600">{p.detail}</p>
    </div>
  );
  if (!phone) return <div className="grid gap-2 sm:grid-cols-3">{q.data.providers.map(card)}</div>;
  const s = providerSummary(q.data.providers);
  return (
    // one line on a phone; it opens by itself while a set-up provider is off, so a problem is never folded away
    <ProviderFold key={String(s.needsAttention)} startOpen={s.needsAttention} summary={s.text} alert={s.needsAttention}>
      {s.ordered.map(card)}
    </ProviderFold>
  );
}

function ProviderFold({ startOpen, summary, alert, children }: { startOpen: boolean; summary: string; alert: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="rounded-card border border-hairline bg-surface">
      <summary className="flex cursor-pointer items-center justify-between gap-2 p-3">
        <span className="min-w-0">
          <span className="t-body block font-semibold">Payment providers</span>
          <span className={`t-meta block ${alert ? "font-semibold text-mall" : "text-ink-600"}`}>{summary}</span>
        </span>
        <span className="t-meta shrink-0 text-ink-600">{open ? "Hide" : "Show"}</span>
      </summary>
      <div className="space-y-2 border-t border-hairline p-2">{children}</div>
    </details>
  );
}

const PAYOUT_WORDS: Record<string, string> = {
  pending: "Waiting to be sent", submitted: "On its way", completed: "In your wallet", failed: "Failed, back in the ZazaPay balance", held: "Held by ZazaPay for a check", review: "Held by ZazaPay for a check",
};

/** What ZazaPay holds for the shop and what it has sent on. Shown only once ZazaPay is set up; it reads and never moves money. */
function ZazapayMoney() {
  const q = useQuery({ queryKey: ["admin", "zazapay-account"], queryFn: () => api<ZazapayAccount>("/admin/payments/zazapay"), staleTime: 60_000 });
  if (q.isError) return <ErrorCard message="Could not load the ZazaPay account." onRetry={() => void q.refetch()} />;
  if (!q.data?.configured) return null;
  const { balances, payouts, problems } = q.data;
  return (
    <section aria-label="ZazaPay account" className="space-y-2 rounded-card border border-hairline bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="t-body font-semibold">ZazaPay account</h3>
        <button type="button" onClick={() => void q.refetch()} disabled={q.isFetching} className="t-meta rounded-pill border border-hairline px-3 py-1 disabled:opacity-60">{q.isFetching ? "Checking…" : "Refresh"}</button>
      </div>
      {problems.map((p) => <p key={p} role="alert" className="t-meta text-mall">{p}</p>)}
      {balances ? <p className="t-body">Balance: {balances.length === 0 ? "nothing held" : balances.map((b) => `${b.available} ${b.asset}${Number(b.reserved) > 0 ? ` (and ${b.reserved} set aside)` : ""}`).join(", ")}</p> : null}
      {payouts ? payouts.length === 0 ? <p className="t-meta text-ink-600">No payouts yet.</p> : (
        <ul aria-label="ZazaPay payouts" className="divide-y divide-hairline">
          {payouts.map((p, i) => (
            <li key={p.reference || i} className="flex flex-wrap justify-between gap-2 py-2 t-body">
              <span className="min-w-0 break-all">{p.net} USDT <span className="t-meta text-ink-600">after {p.fees} in fees{p.paymentReference ? ` · ${p.paymentReference}` : ""}{p.createdAt ? ` · ${new Date(p.createdAt).toLocaleString()}` : ""}</span></span>
              <span className={["failed", "held", "review"].includes(p.status) ? "font-semibold text-mall" : ""}>{PAYOUT_WORDS[p.status] ?? p.status}{p.txHash ? <> · <a className="underline" href={`https://tronscan.org/#/transaction/${p.txHash}`} target="_blank" rel="noreferrer">Transaction</a></> : null}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** A node check can only ever be a snapshot: show when it was taken and say plainly when it is old. */
function ageText(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
}

function NodeFacts({ r }: { r: FlashcoinAdminReport }) {
  const n = r.node;
  if (!n) return <p className="t-meta text-ink-600">No node check has been run yet. Nothing about the node is assumed.</p>;
  const rows: [string, string][] = [
    ["Checked", `${new Date(n.checkedAt).toLocaleString()} (${ageText(n.checkedAt)}, took ${n.durationMs} ms)`],
    ["Last time a node answered", r.lastNodeReachedAt ? new Date(r.lastNodeReachedAt).toLocaleString() : "Never"],
    ["Node RPC", n.rpc.ok ? "Answering" : `Not answering: ${n.rpc.message ?? "unknown"}`],
    ["Network peers (backend probe)", `${n.p2p.handshakes} of ${n.p2p.tried} completed the Flashcoin handshake (${n.p2p.refused} refused, ${n.p2p.timedOut} timed out); DNS seeds ${n.p2p.dnsOk}/${n.p2p.dnsTotal}`],
  ];
  if (n.node) {
    rows.push(
      ["Software", `${n.node.subversion} (protocol ${n.node.protocolVersion})`],
      ["Chain", `${n.node.chain}, block 0 ${n.node.genesisMatches ? "matches" : "DOES NOT match"} the original genesis`],
      ["Height", `${n.node.blocks} blocks / ${n.node.headers} headers · ${(n.node.verificationProgress * 100).toFixed(2)}% verified · ${n.sync.state.toLowerCase()}`],
      ["Newest block", n.node.tipAgeSeconds === null ? "unknown" : `${n.node.tipAgeSeconds} s old`],
      ["Best block", n.node.bestBlockHash],
      ["Peers", `${n.peers?.count ?? 0} connected${n.sync.heightGap === null ? "; no independent height to compare" : `; ${Math.abs(n.sync.heightGap)} block(s) from the independent peer median`}`],
    );
  }
  rows.push(["Receiving address", !n.address.configured ? "Not configured" : !n.address.formatValid ? `Invalid (${n.address.reason ?? "?"})` : n.address.nodeSaysMine === true ? "Valid, key held by the node wallet" : n.address.nodeSaysMine === false ? "Valid, but the wallet does not hold the key" : "Valid format; key control not provable yet"]);
  return (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[14rem_1fr]">
      {rows.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="t-meta font-semibold">{k}</dt>
          <dd className="t-meta break-words text-ink-600">{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The Flashcoin health panel: the real node check, then every requirement and its evidence. */
function FlashcoinPanel({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["admin", "flashcoin-report"],
    queryFn: () => api<FlashcoinAdminReport>("/admin/payments/flashcoin"),
  });
  const run = useMutation({
    mutationFn: () => api<FlashcoinAdminReport>("/admin/payments/flashcoin/health-check", { method: "POST" }),
    onSuccess: (fresh) => {
      qc.setQueryData(["admin", "flashcoin-report"], fresh);
      void qc.invalidateQueries({ queryKey: ["admin", "payment-providers"] });
    },
  });
  if (q.isError) return <ErrorCard message="Could not load the Flashcoin report." onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-24 rounded-card" aria-hidden="true" />;
  const r = q.data;
  const passed = r.requirements.filter((x) => x.status === "PASS").length;
  return (
    <details className="rounded-card border border-hairline bg-surface p-3">
      <summary className="cursor-pointer t-body font-semibold">
        Flashcoin health · <span className={r.enabled ? "text-accent-green" : "text-mall"}>{r.enabled ? "Enabled" : "Disabled"}</span>
        <span className="t-meta ml-2 font-normal text-ink-600">{passed} of {r.requirements.length} checks pass</span>
      </summary>
      <p className="t-meta mt-2 text-ink-600">{r.summary}</p>
      <p className="t-meta text-ink-400">
        {r.asset} · {r.network} · report built {new Date(r.checkedAt).toLocaleString()}
      </p>
      <div className="mt-3 rounded-card border border-hairline p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="t-body font-semibold">Node and network</h3>
          {canManage ? (
            <button type="button" className="admin-btn rounded-pill px-4 py-1.5 t-body font-semibold text-white" disabled={run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? "Checking the node…" : "Run health check"}
            </button>
          ) : null}
        </div>
        {run.isError ? <p role="alert" className="t-meta mb-2 text-mall">The check could not run. Try again in a minute.</p> : null}
        <NodeFacts r={r} />
        {r.setup.rpcMissing.length > 0 || r.setup.problems.length > 0 ? (
          <ul className="t-meta mt-2 list-disc pl-5 text-ink-600">
            {r.setup.rpcMissing.length > 0 ? <li>Not configured: {r.setup.rpcMissing.join(", ")}</li> : null}
            {r.setup.problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        ) : null}
        <p className="t-meta mt-2 text-ink-400">A check reads the node and the network. It cannot be set to pass by hand, and it never turns on payments.</p>
      </div>
      {r.failedChecks.length > 0 ? <p className="t-meta mt-2 text-ink-600">Not passing: {r.failedChecks.join(", ")}</p> : null}
      <ol className="mt-2 space-y-1">
        {r.requirements.map((req) => (
          <li key={req.id} className="flex items-start gap-2 border-t border-hairline pt-1 first:border-0">
            <Badge tone={req.status === "PASS" ? "bg-accent-green/10 text-accent-green" : "bg-mall/10 text-mall"}>{req.status}</Badge>
            <span className="min-w-0 flex-1">
              <span className="t-meta block font-semibold">{req.requirement}</span>
              <span className="t-meta block text-ink-600">{req.evidence}</span>
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function AttemptDetail({ id, canManage }: { id: string; canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["admin", "payment-attempt", id],
    queryFn: () => api<AdminPaymentAttemptDetail>(`/admin/payments/attempts/${id}`),
  });
  const reconcile = useMutation({
    mutationFn: () => api<AdminPaymentAttempt>(`/admin/payments/attempts/${id}/reconcile`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "payment-attempt", id] });
      void qc.invalidateQueries({ queryKey: ["admin", "payment-attempts"] });
      void qc.invalidateQueries({ queryKey: ["admin", "payments"] });
    },
  });

  if (q.isError) return <ErrorCard message="Could not load the attempt." onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-20 rounded-card" aria-hidden="true" />;
  const { attempt, events, order } = q.data;
  return (
    <div className="space-y-2 px-2 py-2">
      <div className="grid gap-1 sm:grid-cols-2">
        <p className="t-meta text-ink-600">Order <span className="font-mono text-ink">{order.id.slice(0, 8)}…</span> · {order.status} · total ${order.total}</p>
        <p className="t-meta text-ink-600">Order payment: {order.paymentMethod ? METHOD_LABELS[order.paymentMethod] ?? order.paymentMethod : "—"} / {order.paymentStatus ?? "—"}</p>
        <p className="t-meta text-ink-600">Internal ref <span className="font-mono text-ink">{attempt.internalReference}</span></p>
        <p className="t-meta text-ink-600">Provider ref <span className="font-mono text-ink">{attempt.providerReference ?? "—"}</span></p>
        <p className="t-meta text-ink-600">Customer {attempt.customer} · {attempt.phoneMasked ?? "no wallet"}</p>
        <p className="t-meta text-ink-600">Expires {new Date(attempt.expiresAt).toLocaleString()}{attempt.verifiedAt ? ` · verified ${new Date(attempt.verifiedAt).toLocaleString()}` : ""}</p>
      </div>
      {attempt.failure ? <p className="t-meta text-mall">{attempt.failure.code}: {attempt.failure.message}</p> : null}
      <ol className="space-y-1">
        {events.map((e) => (
          <li key={e.id} className="t-meta text-ink-600">
            <span className="font-semibold text-ink">{e.status}</span> · {e.source.toLowerCase()} · {new Date(e.at).toLocaleString()}
            {e.detail ? <span className="block break-all font-mono text-[11px] text-ink-400">{JSON.stringify(e.detail)}</span> : null}
          </li>
        ))}
      </ol>
      {canManage && attempt.status !== "SUCCEEDED" ? (
        <button
          type="button"
          onClick={() => reconcile.mutate()}
          disabled={reconcile.isPending}
          className="rounded-pill border border-pink px-4 py-1.5 t-body font-semibold text-pink disabled:opacity-60"
        >
          {reconcile.isPending ? "Checking provider…" : "Re-check with provider"}
        </button>
      ) : null}
      {reconcile.isError ? <p role="alert" className="t-meta text-mall">{reconcile.error.message}</p> : null}
    </div>
  );
}

function Attempts({ canManage, range }: { canManage: boolean; range: Range }) {
  const [q, setQ] = useState("");
  const [provider, setProvider] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);

  const params = new URLSearchParams({ page: String(page), take: String(TAKE) });
  if (q.trim()) params.set("q", q.trim());
  if (provider) params.set("provider", provider);
  if (status) params.set("status", status);
  rangeParams(range, params);
  const key = params.toString();

  const list = useQuery({
    queryKey: ["admin", "payment-attempts", key],
    queryFn: () => api<AdminPaymentAttemptList>(`/admin/payments/attempts?${key}`),
    placeholderData: (prev) => prev,
  });

  const change = (set: (v: string) => void) => (v: string) => {
    set(v);
    setPage(1);
    setOpen(null);
  };
  const total = list.data?.total ?? 0;
  const first = total === 0 ? 0 : (page - 1) * TAKE + 1;
  const last = Math.min(page * TAKE, total);

  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <input
          aria-label="Search attempts"
          placeholder="Attempt, order, reference or customer…"
          value={q}
          onChange={(e) => change(setQ)(e.target.value)}
          className={`${inputCls} bg-surface lg:col-span-2`}
        />
        <select aria-label="Attempt provider" value={provider} onChange={(e) => change(setProvider)(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any provider</option>
          {PAYMENT_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_LABELS[p]}</option>)}
        </select>
        <select aria-label="Attempt status" value={status} onChange={(e) => change(setStatus)(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">Any status</option>
          {["CREATED", "REQUIRES_ACTION", "PENDING", "SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "UNDER_REVIEW", "REORGED"].map((s) => (
            <option key={s} value={s}>{s.replaceAll("_", " ").toLowerCase()}</option>
          ))}
        </select>
      </div>
      <p className="t-meta text-ink-600" aria-live="polite">
        {list.data ? `${first}–${last} of ${total} attempts` : "Loading attempts…"}
      </p>
      {list.isError ? <ErrorCard message="Could not load payment attempts." onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Online payment attempts" head={["Attempt", "Order", "Customer", "Provider", "Amount", "Status", "Provider ref", "Created", ""]}>
          {list.data.items.length === 0 ? (
            <tr><td colSpan={9} className="t-body px-2 py-6 text-center text-ink-600">No payment attempts match these filters.</td></tr>
          ) : list.data.items.map((a) => (
            <Fragment key={a.id}>
              <tr>
                <td className="px-2 font-mono text-xs">{a.id.slice(0, 8)}…</td>
                <td className="px-2 font-mono text-xs">{a.orderId.slice(0, 8)}…</td>
                <td className="px-2">{a.customer}</td>
                <td className="px-2">{a.providerLabel}</td>
                <td className="px-2 tabular-nums">${a.amount}</td>
                <td className="px-2"><Badge tone={statusTone(a.status)}>{a.status.replaceAll("_", " ")}</Badge></td>
                <td className="px-2 font-mono text-xs">{a.providerReference ? `${a.providerReference.slice(0, 12)}…` : "—"}</td>
                <td className="px-2">{new Date(a.createdAt).toLocaleDateString()}</td>
                <td className="px-2">
                  <button type="button" onClick={() => setOpen(open === a.id ? null : a.id)} className="rounded-badge px-1.5 py-1 text-left underline-offset-2 hover:underline">
                    {open === a.id ? "hide" : "details"}
                  </button>
                </td>
              </tr>
              {open === a.id ? (
                <tr><td colSpan={9} className="bg-pink-soft"><AttemptDetail id={a.id} canManage={canManage} /></td></tr>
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

function Records({ range }: { range: Range }) {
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
  rangeParams(range, params);
  const key = params.toString();

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const download = async () => {
    setExporting(true);
    setExportError(null);
    try {
      // the same filters as the list, without the paging
      const filters = new URLSearchParams(params);
      filters.delete("page");
      filters.delete("take");
      await downloadFile(`/admin/payments/export.csv?${filters.toString()}`, `lazaada-payments-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "The export failed.");
    } finally {
      setExporting(false);
    }
  };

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
          {Object.entries(METHOD_LABELS).map(([m, label]) => <option key={m} value={m}>{label}</option>)}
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
        <span className="flex gap-2">
          <button type="button" onClick={() => void download()} disabled={exporting} className="t-meta rounded-pill border border-hairline px-3 py-1 disabled:opacity-60">
            {exporting ? "Preparing…" : "Download CSV"}
          </button>
          <button type="button" onClick={clear} className="t-meta rounded-pill border border-hairline px-3 py-1">Clear filters</button>
        </span>
      </div>
      {exportError ? <p role="alert" className="t-meta text-mall">{exportError}</p> : null}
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
              <td className="px-2">{METHOD_LABELS[p.method] ?? p.method}</td>
              <td className="px-2 tabular-nums">${p.amount}</td>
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

export function AdminPayments() {
  const { user } = useAuth();
  const canManage = can(user?.adminRole, "payments:manage");
  const [tab, setTab] = useState<Tab>("records");
  const [range, setRange] = useState<Range>({ from: "", to: "" });

  const tabBtn = (t: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === t}
      onClick={() => setTab(t)}
      className={`rounded-pill px-4 py-1.5 t-body font-semibold ${tab === t ? "bg-pink text-white" : "border border-hairline bg-surface text-ink-600"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      <ProviderStrip />
      <ZazapayMoney />
      <FlashcoinPanel canManage={canManage} />
      <DateRange range={range} onChange={setRange} />
      <Overview range={range} />
      <div role="tablist" aria-label="Payment views" className="flex gap-2">
        {tabBtn("records", "Payment records")}
        {tabBtn("attempts", "Online attempts")}
        {tabBtn("reconciliation", "Reconciliation")}
      </div>
      {tab === "records" ? <Records range={range} /> : tab === "attempts" ? <Attempts canManage={canManage} range={range} /> : <Reconciliation range={range} />}
    </div>
  );
}
