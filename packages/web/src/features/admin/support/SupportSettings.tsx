/** Admin > Support settings: hours and messages, retry waits, saved replies, and agents. Channels live in Communications. */
import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type { SupportSettings as Settings } from "@lazaada/shared";
import { api } from "../../../lib/api";
import { ErrorCard } from "../../../components/ui/States";
import { AlertSettings, } from "../../../components/support/ContactOptions";
import { useSupportConfig } from "../../../components/support/SupportChat";
import { inputCls } from "../cells";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const box = "space-y-3 rounded-card border border-hairline bg-surface p-4";
const btn = "rounded-pill bg-ink-900 px-4 py-2 t-body font-semibold text-white disabled:opacity-50";

export function SupportSettings() {
  const qc = useQueryClient();
  const cfg = useSupportConfig().data;
  const settings = useQuery({ queryKey: ["admin", "support", "settings"], queryFn: () => api<Settings>("/admin/support/settings") });
  const agents = useQuery({ queryKey: ["admin", "support", "agents"], queryFn: () => api<{ items: { id: string; name: string; email: string; open: number; lastSeen: string | null }[] }>("/admin/support/agents") });
  const replies = useQuery({ queryKey: ["admin", "support", "replies"], queryFn: () => api<{ items: { id: string; title: string; body: string }[] }>("/admin/support/replies") });
  const [f, setF] = useState<Settings | null>(null);
  const [holidays, setHolidays] = useState("");
  const [retryText, setRetryText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reply, setReply] = useState({ title: "", body: "" });
  useEffect(() => { if (settings.data) { setF(settings.data); setHolidays(settings.data.holidays.join("\n")); setRetryText(settings.data.retryMinutes.join(", ")); } }, [settings.data]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!f) return;
    setMsg(null); setErr(null);
    try {
      await api("/admin/support/settings", { method: "PUT", body: { ...f, holidays: holidays.split(/\s+/).filter(Boolean), retryMinutes: retryText.split(/[\s,]+/).filter(Boolean).map(Number) } });
      setMsg("Settings saved.");
      void qc.invalidateQueries({ queryKey: ["admin", "support"] });
      void qc.invalidateQueries({ queryKey: ["support", "config"] });
    } catch (x) { setErr(x instanceof Error ? x.message : "Could not save"); }
  };
  return (
    <div className="space-y-4">
      <h2 className="t-title text-ink-900">Support settings</h2>
      {settings.isError ? <ErrorCard onRetry={() => void settings.refetch()} /> : null}
      {msg ? <p role="status" className="rounded-card bg-green-50 px-3 py-2 t-body text-green-800">{msg}</p> : null}
      {err ? <p role="alert" className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800">{err}</p> : null}

      {f ? (
        <form onSubmit={(e) => void save(e)} className={box} aria-label="Availability and messages">
          <h3 className="t-body font-semibold">Availability</h3>
          <label className="flex items-center gap-2 t-body"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Support is available (switch off to show the away message all the time)</label>
          <label className="block t-meta">Time zone<input className={`${inputCls} mt-0.5 w-full`} value={f.timeZone} onChange={(e) => setF({ ...f, timeZone: e.target.value })} /></label>
          <div className="grid gap-2 sm:grid-cols-2">
            {DAYS.map((d, i) => {
              const h = f.hours[i];
              const setDay = (v: Settings["hours"][number]) => setF({ ...f, hours: f.hours.map((x, j) => (j === i ? v : x)) });
              return (
                <fieldset key={d} className="flex flex-wrap items-center gap-2 t-meta">
                  <legend className="sr-only">{d}</legend>
                  <label className="flex w-28 items-center gap-1"><input type="checkbox" checked={h !== null} onChange={(e) => setDay(e.target.checked ? { open: "09:00", close: "18:00" } : null)} />{d}</label>
                  {h ? (
                    <>
                      <input type="time" aria-label={`${d} opens`} value={h.open} onChange={(e) => setDay({ ...h, open: e.target.value })} className={inputCls} />
                      <span>to</span>
                      <input type="time" aria-label={`${d} closes`} value={h.close} onChange={(e) => setDay({ ...h, close: e.target.value })} className={inputCls} />
                    </>
                  ) : <span className="text-ink-600">Closed</span>}
                </fieldset>
              );
            })}
          </div>
          <label className="block t-meta">Holidays (one date per line, YYYY-MM-DD)<textarea rows={2} className={`${inputCls} mt-0.5 w-full`} value={holidays} onChange={(e) => setHolidays(e.target.value)} /></label>
          <label className="block t-meta">Expected response time<input className={`${inputCls} mt-0.5 w-full`} value={f.responseTime} onChange={(e) => setF({ ...f, responseTime: e.target.value })} /></label>
          <label className="block t-meta">Message while available<textarea rows={2} className={`${inputCls} mt-0.5 w-full`} value={f.openMessage} onChange={(e) => setF({ ...f, openMessage: e.target.value })} /></label>
          <label className="block t-meta">Message outside hours<textarea rows={2} className={`${inputCls} mt-0.5 w-full`} value={f.closedMessage} onChange={(e) => setF({ ...f, closedMessage: e.target.value })} /></label>
          <h3 className="t-body font-semibold">Alerts</h3>
          <label className="flex items-center gap-2 t-body"><input type="checkbox" checked={f.notifyAllAgents} onChange={(e) => setF({ ...f, notifyAllAgents: e.target.checked })} />Alert every agent about unassigned conversations</label>
          <label className="flex items-center gap-2 t-body"><input type="checkbox" checked={f.emailAgents} onChange={(e) => setF({ ...f, emailAgents: e.target.checked })} />Email agents when a new conversation arrives</label>
          <label className="flex items-center gap-2 t-body"><input type="checkbox" checked={f.emailCustomers} onChange={(e) => setF({ ...f, emailCustomers: e.target.checked })} />Email customers when an agent replies</label>
          <label className="block t-meta">Raise unassigned conversations to high priority after (minutes, 0 = never)
            <input type="number" min={0} max={10080} className={`${inputCls} mt-0.5 w-32`} value={f.escalateAfterMinutes} onChange={(e) => setF({ ...f, escalateAfterMinutes: Number(e.target.value) })} />
          </label>
          <label className="block t-meta">Retry waits for failed notifications and WhatsApp replies (minutes, in order, comma-separated)
            <input className={`${inputCls} mt-0.5 w-full`} value={retryText} onChange={(e) => setRetryText(e.target.value)} aria-describedby="retry-help" />
            <span id="retry-help" className="block text-ink-600">The number of waits is the most retries; after the last one a try is marked failed. Default 1, 5, 15, 30, 60.</span>
          </label>
          <button type="submit" className={btn}>Save settings</button>
        </form>
      ) : null}

      <section className={box} aria-label="Your alerts">
        <h3 className="t-body font-semibold">Your alerts on this device</h3>
        <AlertSettings cfg={cfg} chime="incoming" />
      </section>

      <section className={box} aria-label="Saved replies">
        <h3 className="t-body font-semibold">Saved replies</h3>
        <ul className="divide-y divide-hairline">
          {replies.data?.items.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-2 py-1.5">
              <span><span className="font-semibold">{r.title}</span><span className="block whitespace-pre-wrap t-meta text-ink-600">{r.body}</span></span>
              <button type="button" onClick={() => void api(`/admin/support/replies/${r.id}`, { method: "DELETE" }).then(() => replies.refetch())} className="t-meta text-mall underline">Delete</button>
            </li>
          ))}
        </ul>
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void api("/admin/support/replies", { method: "POST", body: reply }).then(() => { setReply({ title: "", body: "" }); void replies.refetch(); }, (x: Error) => setErr(x.message)); }}>
          <input aria-label="Saved reply title" placeholder="Title" required minLength={2} maxLength={80} className={`${inputCls} w-full`} value={reply.title} onChange={(e) => setReply({ ...reply, title: e.target.value })} />
          <textarea aria-label="Saved reply text" placeholder="Text" required rows={2} maxLength={4000} className={`${inputCls} w-full`} value={reply.body} onChange={(e) => setReply({ ...reply, body: e.target.value })} />
          <button type="submit" className={btn}>Add saved reply</button>
        </form>
      </section>

      <section className={box} aria-label="Channels">
        <h3 className="t-body font-semibold">Channels and retries</h3>
        <p className="t-meta text-ink-600">WhatsApp Business, website calling, browser push and the retry queue are checked, switched on and tested in Communications.</p>
        <Link to="/admin/communications" className="inline-block rounded-pill border border-hairline px-3 py-1 t-meta font-semibold">Open Communications</Link>
      </section>

      <section className={box} aria-label="Agents">
        <h3 className="t-body font-semibold">Agents and workload</h3>
        <ul className="divide-y divide-hairline text-sm">
          {agents.data?.items.map((a) => <li key={a.id} className="flex justify-between py-1.5"><span>{a.name}</span><span className="text-ink-600">{a.open} open · {a.lastSeen ? `seen ${new Date(a.lastSeen).toLocaleString()}` : "not seen yet"}</span></li>)}
        </ul>
      </section>

    </div>
  );
}
