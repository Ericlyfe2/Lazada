/**
 * The customer's side of support chat: their conversations, starting one (signed in, or as a guest with name and email),
 * and the conversation itself. Used on the Support page and in the floating support panel.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, CATEGORY_LABELS, STATUS_LABELS, SUPPORT_CATEGORIES,
  type SupportCategory, type SupportConfigDto, type SupportConversationDto, type SupportThreadDto,
} from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAuth } from "../../providers/AuthProvider";
import { Icon } from "../ui/Icon";
import { Bubbles } from "./Bubbles";
import { useThread } from "./useThread";

const input = "mt-1 w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body";
const primary = "rounded-pill bg-pink px-4 py-2 t-body font-semibold text-white disabled:opacity-50";
const quiet = "rounded-pill border border-hairline px-3 py-1.5 t-meta font-semibold disabled:opacity-50";
const BASE = "/support/conversations";

export function useSupportConfig() {
  return useQuery({ queryKey: ["support", "config"], queryFn: () => api<SupportConfigDto>("/support/config"), staleTime: 60_000 });
}

export function useMyConversations(enabled = true) {
  const { user } = useAuth();
  return useQuery({ queryKey: ["support", "mine", user?.id ?? "guest"], queryFn: () => api<{ items: SupportConversationDto[] }>(BASE), enabled, refetchInterval: 30_000 });
}

function Availability({ cfg }: { cfg: SupportConfigDto | undefined }) {
  if (!cfg) return null;
  const a = cfg.availability;
  const label = a.agentOnline ? "Online" : a.open ? "Open, an agent will reply soon" : "Away";
  return (
    <span className="flex items-center gap-1.5 t-meta text-ink-600" data-testid="availability">
      <span className={`h-2 w-2 rounded-full ${a.agentOnline ? "bg-green-500" : a.open ? "bg-amber-400" : "bg-ink-400"}`} aria-hidden="true" />
      {label}
    </span>
  );
}

function StartForm({ orderId, about, onStarted }: { orderId: string | null; about: string | null; onStarted: (t: SupportThreadDto) => void }) {
  const { user } = useAuth();
  const clientId = useRef(crypto.randomUUID());
  const [f, setF] = useState({ category: (orderId ? "ORDERS" : about ? "PRODUCTS" : "OTHER") as SupportCategory, subject: about ? `Question about ${about}`.slice(0, 120) : "", body: "", name: "", email: "", website: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const t = await api<SupportThreadDto>(BASE, {
        method: "POST",
        body: { category: f.category, subject: f.subject, body: f.body, clientId: clientId.current, ...(orderId && user ? { orderId } : {}), ...(user ? {} : { guest: { name: f.name, email: f.email }, website: f.website }) },
      });
      clientId.current = crypto.randomUUID();
      onStarted(t);
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Could not send. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2" aria-label="Start a conversation">
      {err ? <p role="alert" className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800">{err}</p> : null}
      {!user ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block t-meta font-semibold">Your name<input className={input} required minLength={2} maxLength={80} autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="block t-meta font-semibold">Email<input className={input} type="email" required maxLength={200} autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        </div>
      ) : null}
      {/* left empty by people: bots tend to fill it */}
      <input type="text" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
      <label className="block t-meta font-semibold">Topic
        <select className={input} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as SupportCategory })}>
          {SUPPORT_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
        </select>
      </label>
      {orderId && user ? <p className="t-meta text-ink-600">About order {orderId.slice(0, 8)}</p> : null}
      <label className="block t-meta font-semibold">Subject<input className={input} required minLength={3} maxLength={120} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></label>
      <label className="block t-meta font-semibold">Message<textarea className={input} required rows={3} maxLength={4000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></label>
      <button type="submit" disabled={busy} className={primary}>{busy ? "Sending…" : "Send message"}</button>
    </form>
  );
}

function RecoverForm({ onOpened }: { onOpened: (t: SupportThreadDto) => void }) {
  const [f, setF] = useState({ reference: "", code: "" });
  const [err, setErr] = useState<string | null>(null);
  return (
    <form className="space-y-2" aria-label="Continue a conversation" onSubmit={(e) => { e.preventDefault(); setErr(null); void api<SupportThreadDto>("/support/recover", { method: "POST", body: f }).then(onOpened, (x: Error) => setErr(x.message)); }}>
      <p className="t-meta text-ink-600">Wrote to us without an account? Enter the reference and code you were given.</p>
      {err ? <p role="alert" className="t-meta text-mall">{err}</p> : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block t-meta font-semibold">Reference<input className={input} placeholder="LZD-SUP-000001" required value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
        <label className="block t-meta font-semibold">Code<input className={input} required maxLength={8} autoComplete="off" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
      </div>
      <button type="submit" className={quiet}>Open conversation</button>
    </form>
  );
}

function Thread({ id, recoveryCode, onBack, active }: { id: string; recoveryCode: string | null; onBack: () => void; active: boolean }) {
  const qc = useQueryClient();
  const cfg = useSupportConfig().data;
  const t = useThread(BASE, id, { side: "customer", active });
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [stars, setStars] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const c = t.conversation;
  const ended = c?.status === "RESOLVED" || c?.status === "CLOSED";
  const act = async (path: string, body?: unknown) => {
    try { await api(`${BASE}/${id}/${path}`, { method: "POST", body }); await t.reload(true); void qc.invalidateQueries({ queryKey: ["support", "mine"] }); }
    catch (x) { setNote(x instanceof Error ? x.message : "Something went wrong"); }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText("");
    if (!(await t.send(body))) setText((v) => v || "");
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!(ATTACHMENT_TYPES as readonly string[]).includes(f.type)) { setNote("Send a photo (JPG, PNG, WebP or GIF) or a PDF."); return; }
    if (f.size > ATTACHMENT_MAX_BYTES) { setNote("Files can be up to 3 MB."); return; }
    setNote(null);
    void t.upload(f);
  };
  if (t.error) return <div className="space-y-2"><p role="alert" className="t-body text-mall">{t.error}</p><button type="button" className={quiet} onClick={onBack}>Back</button></div>;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="support-thread">
      <div className="flex items-center gap-2 border-b border-hairline pb-2">
        <button type="button" aria-label="Back to conversations" onClick={onBack} className="rounded-full p-1 hover:bg-surface-alt"><Icon name="back" size={18} /></button>
        <div className="min-w-0 flex-1">
          <p className="truncate t-body font-semibold">{c?.subject ?? "Conversation"}</p>
          <p className="t-meta text-ink-600">
            {c ? <><span data-testid="support-reference">{c.reference}</span> · {STATUS_LABELS[c.status]}{c.agent ? ` · ${c.agent}` : ""}</> : "Loading…"}
          </p>
        </div>
        <Availability cfg={cfg} />
      </div>
      {!t.connected ? <p role="status" className="mt-2 rounded-card bg-amber-50 px-3 py-1.5 t-meta text-amber-900">Reconnecting… messages you send will be kept and retried.</p> : null}
      {recoveryCode ? (
        <p className="mt-2 rounded-card bg-pink-soft px-3 py-2 t-meta" data-testid="recovery-code">
          Keep this to come back from another browser: reference <strong>{c?.reference}</strong>, code <strong>{recoveryCode}</strong>.
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto py-3">
        <Bubbles base={`${BASE}/${id}`} messages={t.messages} pending={t.pending} side="customer" otherTyping={t.otherTyping}
          onRetry={(p) => void t.send(p.body, p.clientId)} onDismiss={t.dismiss} />
      </div>
      {note ? <p role="alert" className="t-meta text-mall">{note}</p> : null}
      {c?.status === "CLOSED" ? (
        <div className="space-y-2 border-t border-hairline pt-2">
          <p className="t-meta text-ink-600">This conversation is closed.</p>
          <button type="button" className={quiet} onClick={() => void act("reopen")}>Reopen conversation</button>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex items-end gap-2 border-t border-hairline pt-2">
          <input ref={file} type="file" className="hidden" accept={ATTACHMENT_TYPES.join(",")} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <button type="button" aria-label="Attach a photo or PDF" onClick={() => file.current?.click()} className="rounded-full p-2 text-ink-600 hover:bg-surface-alt"><Icon name="clip" size={20} /></button>
          <label className="sr-only" htmlFor={`msg-${id}`}>Message</label>
          <textarea id={`msg-${id}`} rows={1} maxLength={4000} value={text} placeholder="Write a message…"
            onChange={(e) => { setText(e.target.value); t.typing(); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
            className="max-h-32 min-h-10 flex-1 resize-none rounded-2xl border border-hairline bg-surface px-3 py-2 t-body" />
          <button type="submit" aria-label="Send" disabled={!text.trim()} className="rounded-full bg-pink p-2.5 text-white disabled:opacity-40"><Icon name="send" size={18} /></button>
        </form>
      )}
      {ended ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-hairline pt-2">
          {c?.rating ? <p className="t-meta text-ink-600">Thanks for rating this conversation {c.rating} out of 5.</p> : (
            <>
              <span className="t-meta">Rate the help you received:</span>
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" aria-label={`${n} out of 5`} onClick={() => { setStars(n); void act("rating", { rating: n }); }} className={n <= stars ? "text-accent-yellow" : "text-ink-400"}><Icon name="star" size={20} filled={n <= stars} /></button>
              ))}
            </>
          )}
        </div>
      ) : c ? (
        <button type="button" onClick={() => void act("close")} className="mt-2 self-start t-meta text-ink-600 underline">Close this conversation</button>
      ) : null}
    </div>
  );
}

/** List → new / thread. `initial` opens a conversation straight away (from a notification link or ?c=). */
/** `about` (a product title) starts the new-conversation form with that product as the subject. */
export function SupportChat({ initial = null, orderId = null, about = null, active = true, startNew = false }: { initial?: string | null; orderId?: string | null; about?: string | null; active?: boolean; startNew?: boolean }) {
  const qc = useQueryClient();
  const mine = useMyConversations();
  const [view, setView] = useState<{ kind: "list" } | { kind: "new" } | { kind: "thread"; id: string; code: string | null }>(initial ? { kind: "thread", id: initial, code: null } : startNew ? { kind: "new" } : { kind: "list" });
  useEffect(() => { if (initial) setView({ kind: "thread", id: initial, code: null }); }, [initial]);
  const opened = (t: SupportThreadDto) => { void qc.invalidateQueries({ queryKey: ["support", "mine"] }); setView({ kind: "thread", id: t.conversation.id, code: t.recoveryCode ?? null }); };
  if (view.kind === "thread") return <Thread id={view.id} recoveryCode={view.code} active={active} onBack={() => setView({ kind: "list" })} />;
  if (view.kind === "new") {
    return (
      <div className="space-y-2">
        <button type="button" onClick={() => setView({ kind: "list" })} className="flex items-center gap-1 t-meta text-ink-600"><Icon name="back" size={14} />Back</button>
        <StartForm orderId={orderId} about={about} onStarted={opened} />
      </div>
    );
  }
  const items = mine.data?.items ?? [];
  return (
    <div className="space-y-3">
      <button type="button" onClick={() => setView({ kind: "new" })} className={primary}>Start a new conversation</button>
      {mine.isLoading ? <p className="t-body text-ink-600">Loading your conversations…</p> : null}
      {items.length > 0 ? (
        <ul className="divide-y divide-hairline rounded-card border border-hairline" aria-label="Your conversations">
          {items.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => setView({ kind: "thread", id: c.id, code: null })} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-surface-alt">
                <span className="min-w-0 flex-1">
                  <span className="block truncate t-body font-semibold">{c.subject}</span>
                  <span className="block truncate t-meta text-ink-600">{c.reference} · {STATUS_LABELS[c.status]} · {c.lastMessage}</span>
                </span>
                {c.unread ? <span className="rounded-full bg-pink px-2 t-badge text-white" aria-label={`${c.unread} unread`}>{c.unread}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : !mine.isLoading ? <p className="t-meta text-ink-600">You have no conversations yet.</p> : null}
      <RecoverForm onOpened={opened} />
    </div>
  );
}
