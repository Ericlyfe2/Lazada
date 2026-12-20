/** A member's support tickets: open one, read the answers, reply. */
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TicketDto } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard, Section } from "../../components/ui/States";

const input = "mt-1 w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body";
const button = "rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-50";

export function SupportPage() {
  const qc = useQueryClient();
  const tickets = useQuery({ queryKey: ["support"], queryFn: () => api<{ items: TicketDto[] }>("/support/tickets") });
  const [form, setForm] = useState({ subject: "", body: "" });
  const [reply, setReply] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (path: string, body: unknown, done: () => void) => {
    setBusy(true); setErr(null);
    try {
      await api(path, { method: "POST", body });
      done();
      await qc.invalidateQueries({ queryKey: ["support"] });
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Could not send");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 pb-20">
      <Section>
        <form className="space-y-2 p-3" aria-label="New ticket" onSubmit={(e: FormEvent) => { e.preventDefault(); void send("/support/tickets", form, () => setForm({ subject: "", body: "" })); }}>
          <h1 className="t-display">Help and support</h1>
          {err ? <p role="alert" className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800">{err}</p> : null}
          <label className="block t-meta font-semibold">Subject<input className={input} required minLength={3} maxLength={120} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>
          <label className="block t-meta font-semibold">How can we help?<textarea className={input} required rows={3} maxLength={4000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></label>
          <button type="submit" disabled={busy} className={button}>Open ticket</button>
        </form>
      </Section>
      {tickets.isError ? <ErrorCard onRetry={() => void tickets.refetch()} /> : null}
      {!tickets.data && !tickets.isError ? <p className="p-4 t-body text-ink-600">Loading tickets…</p> : null}
      {tickets.data?.items.length === 0 ? <p className="p-4 t-body text-ink-600">You have no tickets.</p> : null}
      {tickets.data?.items.map((t) => (
        <Section key={t.id}>
          <article className="space-y-2 p-3" aria-label={t.subject}>
            <div className="flex justify-between gap-2"><h2 className="t-title break-words">{t.subject}</h2><span className="shrink-0 t-meta font-semibold">{t.status.toLowerCase()}</span></div>
            {t.messages.map((m) => (
              <p key={m.id} className={`whitespace-pre-wrap break-words rounded-card px-3 py-2 t-body ${m.fromStaff ? "mr-6 bg-pink-soft" : "ml-6 bg-surface-alt"}`}>
                <span className="block t-meta text-ink-600">{m.fromStaff ? "Support" : "You"} · {new Date(m.at).toLocaleString()}</span>{m.body}
              </p>
            ))}
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void send(`/support/tickets/${t.id}/messages`, { body: reply[t.id] }, () => setReply((r) => ({ ...r, [t.id]: "" }))); }}>
              <textarea aria-label={`Reply to ${t.subject}`} className={input} rows={2} required maxLength={4000} value={reply[t.id] ?? ""} onChange={(e) => setReply((r) => ({ ...r, [t.id]: e.target.value }))} />
              <button type="submit" disabled={busy || !(reply[t.id] ?? "").trim()} className={button}>Reply</button>
            </form>
          </article>
        </Section>
      ))}
    </div>
  );
}
