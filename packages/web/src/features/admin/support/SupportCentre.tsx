/** Admin > Customer Support Centre: live figures, the inbox, and the conversation an agent is working on. */
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, CATEGORY_LABELS, CHANNEL_LABELS, INBOX_FILTERS, STATUS_LABELS, SUPPORT_CATEGORIES, SUPPORT_PRIORITIES, SUPPORT_STATUSES,
  type InboxFilter, type SupportAvailabilityDto, type SupportConversationDto,
} from "@lazaada/shared";
import { api } from "../../../lib/api";
import { ErrorCard } from "../../../components/ui/States";
import { Icon } from "../../../components/ui/Icon";
import { Bubbles } from "../../../components/support/Bubbles";
import { useThread } from "../../../components/support/useThread";
import { inputCls } from "../cells";

const BASE = "/admin/support/conversations";
const FILTER_LABELS: Record<InboxFilter, string> = {
  all: "All", unread: "Unread", open: "Open", mine: "Assigned to me", unassigned: "Unassigned", high: "High priority",
  waiting_customer: "Waiting for customer", waiting_support: "Waiting for support", resolved: "Resolved", closed: "Closed",
};

interface Stats {
  total: number; open: number; unassigned: number; active: number; waitingSupport: number; waitingCustomer: number; resolved: number; closed: number;
  unreadMessages: number; avgFirstResponseSec: number | null; avgResolutionSec: number | null; satisfaction: number | null; ratings: number;
}
type Row = SupportConversationDto & { customer: { name: string; email: string | null; userId: string | null; username: string | null; walletCode: string | null; phone: string | null; guest: boolean } };
interface Agent { id: string; name: string; email: string; open: number; lastSeen: string | null }
interface Context {
  account: { id: string; email: string | null; firstName: string | null; lastName: string | null; username: string | null; walletCode: string; phone: string | null; status: string } | null;
  guest: { name: string | null; email: string | null; phone: string | null } | null;
  orders: { id: string; status: string; placedAt: string; total: string; payment: { status: string; method: string; verified: boolean; reference: string | null } | null; delivery: string[] }[];
  conversations: { id: string; reference: string; subject: string; status: string }[];
  activity: { type: string; at: string; by: string | null }[];
}

const dur = (s: number | null) => (s === null ? "—" : s < 3600 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86_400).toFixed(1)} days`);
const PRIORITY_TONE: Record<string, string> = { LOW: "bg-slate-100 text-slate-700", NORMAL: "bg-sky-100 text-sky-800", HIGH: "bg-amber-100 text-amber-900", URGENT: "bg-red-100 text-red-800" };

function Card({ label, value, testId }: { label: string; value: string | number; testId?: string }) {
  return <div className="rounded-card border border-hairline bg-surface p-2 md:p-3" data-testid={testId}><p className="t-meta text-ink-600">{label}</p><p className="mt-1 text-lg font-semibold text-ink-900 md:text-xl">{value}</p></div>;
}

export function SupportCentre() {
  const [sp, setSp] = useSearchParams();
  const selected = sp.get("c");
  const [filter, setFilter] = useState<InboxFilter>("open");
  const [channel, setChannel] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const overview = useQuery({ queryKey: ["admin", "support", "overview"], queryFn: () => api<{ stats: Stats; availability: SupportAvailabilityDto }>("/admin/support/overview"), refetchInterval: 15_000 });
  const query = useMemo(() => new URLSearchParams({ filter, q: q.trim(), page: String(page), ...(channel ? { channel } : {}) }).toString(), [filter, q, page, channel]);
  const inbox = useQuery({ queryKey: ["admin", "support", "inbox", query], queryFn: () => api<{ items: Row[]; total: number; page: number; take: number }>(`${BASE}?${query}`), refetchInterval: 5_000, placeholderData: keepPreviousData });
  const open = (id: string | null) => { const next = new URLSearchParams(sp); if (id) next.set("c", id); else next.delete("c"); setSp(next, { replace: true }); };
  const s = overview.data?.stats;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="t-title text-ink-900">Customer Support Centre</h2>
          <p className="t-body text-ink-600">
            {overview.data ? (overview.data.availability.open ? "Within support hours." : "Outside support hours: customers see the away message.") : "Loading…"}{" "}
            <Link to="/admin/support/settings" className="underline">Settings</Link>
          </p>
        </div>
      </div>
      {overview.isError ? <ErrorCard onRetry={() => void overview.refetch()} /> : null}
      {s ? (
        <div className="grid grid-cols-3 gap-2 md:grid-cols-4 md:gap-3 xl:grid-cols-6" aria-label="Support statistics">
          <Card label="Total conversations" value={s.total} testId="stat-total" />
          <Card label="Open" value={s.open} />
          <Card label="Unassigned" value={s.unassigned} testId="stat-unassigned" />
          <Card label="In progress" value={s.active} />
          <Card label="Waiting for support" value={s.waitingSupport} />
          <Card label="Waiting for customer" value={s.waitingCustomer} />
          <Card label="Resolved" value={s.resolved} />
          <Card label="Closed" value={s.closed} />
          <Card label="Unread messages" value={s.unreadMessages} testId="stat-unread" />
          <Card label="Avg first response (90 days)" value={dur(s.avgFirstResponseSec)} />
          <Card label="Avg resolution (90 days)" value={dur(s.avgResolutionSec)} />
          <Card label="Satisfaction" value={s.satisfaction === null ? "No ratings yet" : `${s.satisfaction} / 5 (${s.ratings})`} />
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
        <section aria-label="Support inbox" className={`space-y-2 ${selected ? "max-lg:hidden" : ""}`}>
          <div className="flex flex-wrap gap-1">
            {INBOX_FILTERS.map((f) => (
              <button key={f} type="button" onClick={() => { setFilter(f); setPage(1); }} aria-pressed={filter === f}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${filter === f ? "bg-ink-900 text-white" : "bg-slate-100 text-ink-700"}`}>{FILTER_LABELS[f]}</button>
            ))}
          </div>
          <div className="flex gap-2">
            <input aria-label="Search conversations" placeholder="Name, email, account ID, reference…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className={`${inputCls} min-w-0 flex-1 bg-surface`} />
            <select aria-label="Channel" value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1); }} className={`${inputCls} bg-surface`}>
              <option value="">All channels</option>
              {Object.entries(CHANNEL_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          {inbox.isError ? <ErrorCard onRetry={() => void inbox.refetch()} /> : null}
          <ul className="divide-y divide-hairline overflow-hidden rounded-card border border-hairline bg-surface" data-testid="support-inbox">
            {inbox.data?.items.length === 0 ? <li className="p-3 t-body text-ink-600">No conversations here.</li> : null}
            {inbox.data?.items.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => open(c.id)} aria-current={selected === c.id} className={`w-full px-3 py-2 text-left hover:bg-surface-alt ${selected === c.id ? "bg-pink-soft" : ""}`}>
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate t-body font-semibold">{c.customer.name}</span>
                    {c.unread ? <span className="rounded-full bg-pink px-2 text-xs font-bold text-white" aria-label={`${c.unread} unread`}>{c.unread}</span> : null}
                    <span className="shrink-0 t-meta text-ink-600">{new Date(c.lastActivityAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                  </span>
                  <span className="block truncate t-meta text-ink-600">{c.customer.email ?? c.customer.phone ?? (c.customer.guest ? "Guest" : "")}{c.customer.username ? ` · @${c.customer.username}` : ""}</span>
                  <span className="block truncate t-meta">{c.lastMessage}</span>
                  <span className="mt-1 flex flex-wrap gap-1 text-[11px]">
                    <span className="rounded bg-slate-100 px-1.5">{c.reference}</span>
                    <span className={`rounded px-1.5 ${c.channel === "WHATSAPP" ? "bg-green-100 text-green-800" : "bg-slate-100"}`}>{CHANNEL_LABELS[c.channel]}</span>
                    <span className="rounded bg-slate-100 px-1.5">{STATUS_LABELS[c.status]}</span>
                    <span className={`rounded px-1.5 ${PRIORITY_TONE[c.priority]}`}>{c.priority.toLowerCase()}</span>
                    <span className="rounded bg-slate-100 px-1.5">{c.agent ?? "Unassigned"}</span>
                    {c.orderId ? <span className="rounded bg-slate-100 px-1.5">Order {c.orderId.slice(0, 8)}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {inbox.data && inbox.data.total > inbox.data.take ? (
            <div className="flex items-center justify-between t-meta">
              <span>{(page - 1) * inbox.data.take + 1}–{Math.min(page * inbox.data.take, inbox.data.total)} of {inbox.data.total}</span>
              <span className="flex gap-2">
                <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-pill border border-hairline px-3 py-1 disabled:opacity-50">Previous</button>
                <button type="button" disabled={page * inbox.data.take >= inbox.data.total} onClick={() => setPage(page + 1)} className="rounded-pill border border-hairline px-3 py-1 disabled:opacity-50">Next</button>
              </span>
            </div>
          ) : null}
        </section>
        {selected ? <Workspace key={selected} id={selected} onClose={() => open(null)} /> : <p className="t-body text-ink-600 max-lg:hidden">Choose a conversation to read and reply.</p>}
      </div>
    </div>
  );
}

function Workspace({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const t = useThread(BASE, id, { side: "staff", active: true });
  const agents = useQuery({ queryKey: ["admin", "support", "agents"], queryFn: () => api<{ items: Agent[] }>("/admin/support/agents") });
  const replies = useQuery({ queryKey: ["admin", "support", "replies"], queryFn: () => api<{ items: { id: string; title: string; body: string }[] }>("/admin/support/replies") });
  const ctx = useQuery({ queryKey: ["admin", "support", "context", id], queryFn: () => api<Context>(`${BASE}/${id}/context`), refetchInterval: 30_000 });
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [linkId, setLinkId] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const c = t.conversation;
  useEffect(() => { setText(""); setMode("reply"); }, [id]);

  const change = async (body: Record<string, unknown>, done: string) => {
    setErr(null); setMsg(null);
    try { await api(`${BASE}/${id}`, { method: "PATCH", body }); await t.reload(true); void qc.invalidateQueries({ queryKey: ["admin", "support"] }); setMsg(done); }
    catch (e) { setErr(e instanceof Error ? e.message : "Could not save"); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText("");
    const ok = await t.send(body, crypto.randomUUID(), mode === "note" ? "notes" : "messages");
    if (ok) void qc.invalidateQueries({ queryKey: ["admin", "support"] });
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!(ATTACHMENT_TYPES as readonly string[]).includes(f.type) || f.size > ATTACHMENT_MAX_BYTES) { setErr("Send a photo or PDF up to 3 MB."); return; }
    void t.upload(f);
  };
  if (t.error) return <div><p role="alert" className="t-body text-mall">{t.error}</p><button type="button" onClick={onClose} className="underline">Back</button></div>;
  const whatsapp = c?.channel === "WHATSAPP";
  return (
    <section aria-label="Conversation" className="grid min-w-0 gap-3 2xl:grid-cols-[1fr_18rem]">
      <div className="flex min-h-[32rem] min-w-0 flex-col rounded-card border border-hairline bg-surface p-3">
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline pb-2">
          <button type="button" onClick={onClose} aria-label="Back to inbox" className="rounded-full p-1 lg:hidden"><Icon name="back" size={18} /></button>
          <div className="min-w-0 flex-1">
            <p className="truncate t-body font-semibold">{c?.subject ?? "Loading…"}</p>
            <p className="t-meta text-ink-600">{c?.reference} · <span className={whatsapp ? "font-semibold text-green-700" : ""}>{c ? CHANNEL_LABELS[c.channel] : ""}</span>{c?.rating ? ` · rated ${c.rating}/5` : ""}</p>
          </div>
          {!t.connected ? <span role="status" className="t-meta text-amber-700">Reconnecting…</span> : null}
        </div>
        {c ? (
          <div className="grid grid-cols-2 gap-2 border-b border-hairline py-2 2xl:grid-cols-4">
            <label className="t-meta">Status
              <select aria-label="Status" value={c.status} onChange={(e) => void change({ status: e.target.value }, "Status changed.")} className={`${inputCls} mt-0.5 w-full bg-surface`}>
                {SUPPORT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
              </select>
            </label>
            <label className="t-meta">Priority
              <select aria-label="Priority" value={c.priority} onChange={(e) => void change({ priority: e.target.value }, "Priority changed.")} className={`${inputCls} mt-0.5 w-full bg-surface`}>
                {SUPPORT_PRIORITIES.map((p) => <option key={p} value={p}>{p.toLowerCase()}</option>)}
              </select>
            </label>
            <label className="t-meta">Category
              <select aria-label="Category" value={c.category} onChange={(e) => void change({ category: e.target.value }, "Category changed.")} className={`${inputCls} mt-0.5 w-full bg-surface`}>
                {SUPPORT_CATEGORIES.map((k) => <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>)}
              </select>
            </label>
            <label className="t-meta">Assigned to
              <select aria-label="Assigned to" value={agents.data?.items.find((a) => a.name === c.agent || a.email.startsWith(`${c.agent}@`))?.id ?? ""} onChange={(e) => void change({ assigneeId: e.target.value || null }, e.target.value ? "Assigned." : "Unassigned.")} className={`${inputCls} mt-0.5 w-full bg-surface`}>
                <option value="">Unassigned</option>
                {agents.data?.items.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.open} open)</option>)}
              </select>
            </label>
          </div>
        ) : null}
        {msg ? <p role="status" className="mt-2 rounded bg-green-50 px-2 py-1 t-meta text-green-800">{msg}</p> : null}
        {err ? <p role="alert" className="mt-2 rounded bg-red-50 px-2 py-1 t-meta text-red-800">{err}</p> : null}
        <div className="min-h-0 flex-1 overflow-y-auto py-3" style={{ maxHeight: "28rem" }}>
          <Bubbles base={`${BASE}/${id}`} messages={t.messages} pending={t.pending} side="staff" otherTyping={t.otherTyping}
            onRetry={(p) => void t.send(p.body, p.clientId, p.path)} onDismiss={t.dismiss}
            onRetryWhatsApp={(mid) => void api(`${BASE}/${id}/messages/${mid}/retry`, { method: "POST" }).then(() => t.reload(true), (x: Error) => setErr(x.message))} />
        </div>
        <form onSubmit={(e) => void submit(e)} className="space-y-2 border-t border-hairline pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <div role="radiogroup" aria-label="Message type" className="flex overflow-hidden rounded-full border border-hairline text-xs font-semibold">
              <button type="button" role="radio" aria-checked={mode === "reply"} onClick={() => setMode("reply")} className={`px-3 py-1 ${mode === "reply" ? "bg-ink-900 text-white" : ""}`}>Reply to customer{whatsapp ? " (WhatsApp)" : ""}</button>
              <button type="button" role="radio" aria-checked={mode === "note"} onClick={() => setMode("note")} className={`px-3 py-1 ${mode === "note" ? "bg-amber-400 text-amber-950" : ""}`}>Internal note</button>
            </div>
            {replies.data?.items.length ? (
              <select aria-label="Saved replies" value="" onChange={(e) => { const r = replies.data?.items.find((x) => x.id === e.target.value); if (r) setText((v) => (v ? `${v}\n${r.body}` : r.body)); }} className={`${inputCls} bg-surface text-xs`}>
                <option value="">Saved replies…</option>
                {replies.data.items.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
              </select>
            ) : null}
          </div>
          <div className="flex items-end gap-2">
            <input ref={file} type="file" className="hidden" accept={ATTACHMENT_TYPES.join(",")} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
            {!whatsapp ? <button type="button" aria-label="Attach a file" onClick={() => file.current?.click()} className="rounded-full p-2 text-ink-600 hover:bg-surface-alt"><Icon name="clip" size={20} /></button> : null}
            <textarea aria-label={mode === "note" ? "Internal note" : "Reply"} rows={2} maxLength={4000} value={text}
              onChange={(e) => { setText(e.target.value); if (mode === "reply") t.typing(); }}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit(); }}
              placeholder={mode === "note" ? "Only staff will see this" : "Write a reply (Ctrl+Enter sends)"}
              className={`min-h-12 flex-1 rounded-card border px-3 py-2 t-body ${mode === "note" ? "border-amber-400 bg-amber-50" : "border-hairline bg-surface"}`} />
            <button type="submit" disabled={!text.trim()} className={`rounded-pill px-4 py-2 t-body font-semibold disabled:opacity-40 ${mode === "note" ? "bg-amber-400 text-amber-950" : "bg-pink text-white"}`}>{mode === "note" ? "Add note" : "Send"}</button>
          </div>
        </form>
      </div>

      <aside aria-label="Customer" className="space-y-3 rounded-card border border-hairline bg-surface p-3 text-sm">
        <h3 className="t-body font-semibold">Customer</h3>
        {ctx.isError ? <ErrorCard onRetry={() => void ctx.refetch()} /> : null}
        {ctx.data?.account ? (
          <dl className="space-y-1">
            <div><dt className="t-meta text-ink-600">Name</dt><dd>{[ctx.data.account.firstName, ctx.data.account.lastName].filter(Boolean).join(" ") || "—"}</dd></div>
            <div><dt className="t-meta text-ink-600">Email</dt><dd className="break-all">{ctx.data.account.email ?? "—"}</dd></div>
            <div><dt className="t-meta text-ink-600">Username · wallet</dt><dd>{ctx.data.account.username ?? "—"} · {ctx.data.account.walletCode}</dd></div>
            <div><dt className="t-meta text-ink-600">Account</dt><dd className="break-all font-mono text-xs">{ctx.data.account.id}</dd></div>
            <dd><Link to={`/admin/users?id=${ctx.data.account.id}`} className="underline">View customer profile</Link></dd>
          </dl>
        ) : ctx.data?.guest ? (
          <dl className="space-y-1">
            <div><dt className="t-meta text-ink-600">Name</dt><dd>{ctx.data.guest.name ?? "—"}</dd></div>
            <div><dt className="t-meta text-ink-600">{ctx.data.guest.phone ? "WhatsApp number" : "Email"}</dt><dd className="break-all">{ctx.data.guest.phone ?? ctx.data.guest.email ?? "—"}</dd></div>
            <dd className="t-meta text-ink-600">{whatsapp ? "Not linked to an account." : "Guest: no account."}</dd>
          </dl>
        ) : null}
        {whatsapp && !ctx.data?.account ? (
          <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); void api(`${BASE}/${id}/link`, { method: "POST", body: { userId: linkId.trim() } }).then(() => { setMsg("Linked to the account."); void ctx.refetch(); }, (x: Error) => setErr(x.message)); }}>
            <label className="block t-meta">Link to an account (its sign-in number must be this WhatsApp number)
              <input value={linkId} onChange={(e) => setLinkId(e.target.value)} placeholder="Account ID" className={`${inputCls} mt-0.5 w-full`} />
            </label>
            <button type="submit" disabled={!linkId.trim()} className="rounded-pill border border-hairline px-3 py-1 t-meta disabled:opacity-50">Link</button>
          </form>
        ) : null}
        {ctx.data?.orders.length ? (
          <div>
            <h4 className="t-meta font-semibold">Recent orders</h4>
            <ul className="space-y-1">
              {ctx.data.orders.map((o) => (
                <li key={o.id} className="rounded border border-hairline p-1.5">
                  <Link to={`/admin/orders?q=${o.id}`} className="font-mono text-xs underline">{o.id.slice(0, 8)}</Link> · {o.total} · {o.status.toLowerCase()}
                  <span className="block t-meta text-ink-600">Payment: {o.payment ? `${o.payment.status.toLowerCase()} (${o.payment.method.toLowerCase()}${o.payment.verified ? ", verified" : ""})` : "—"}{o.payment?.reference ? ` · ref ${o.payment.reference}` : ""}</span>
                  <span className="block t-meta text-ink-600">Delivery: {o.delivery.map((d) => d.toLowerCase()).join(", ") || "—"}</span>
                  <span className="block t-meta"><Link to={`/admin/payments?q=${o.id}`} className="underline">Payment record</Link> · <Link to="/admin/deliveries" className="underline">Deliveries</Link></span>
                </li>
              ))}
            </ul>
            <p className="mt-1 t-meta text-ink-600">Money and order changes are made on their own pages, with their own permissions.</p>
          </div>
        ) : null}
        {ctx.data?.conversations.length ? (
          <div>
            <h4 className="t-meta font-semibold">Other conversations</h4>
            <ul>{ctx.data.conversations.map((o) => <li key={o.id}><Link to={`/admin/support?c=${o.id}`} className="underline">{o.reference}</Link> · {o.status}</li>)}</ul>
          </div>
        ) : null}
        {ctx.data?.activity.length ? (
          <div>
            <h4 className="t-meta font-semibold">Activity</h4>
            <ul className="space-y-0.5 t-meta text-ink-600">{ctx.data.activity.map((a, i) => <li key={i}>{new Date(a.at).toLocaleString()} · {a.type.toLowerCase().replace(/_/g, " ")}{a.by ? ` · ${a.by}` : ""}</li>)}</ul>
          </div>
        ) : null}
      </aside>
    </section>
  );
}
