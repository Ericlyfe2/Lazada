/** Admin > Support settings: hours and messages, saved replies, which channels are connected, agents, and delivery tries. */
import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SupportSettings as Settings } from "@lazaada/shared";
import { api } from "../../../lib/api";
import { ErrorCard } from "../../../components/ui/States";
import { AlertSettings, } from "../../../components/support/ContactOptions";
import { useSupportConfig } from "../../../components/support/SupportChat";
import { inputCls } from "../cells";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
interface Channel { connected: boolean; missing: string[] }
interface Channels {
  whatsapp: Channel & { template: string | null; webhook: string | null };
  voice: Channel & { twiml: string | null };
  push: Channel; email: Channel;
  deliveries: { channel: string; status: string; count: number }[];
  calls: { callSid: string; status: string; durationSec: number | null; createdAt: string }[];
}
const box = "space-y-3 rounded-card border border-hairline bg-surface p-4";
const btn = "rounded-pill bg-ink-900 px-4 py-2 t-body font-semibold text-white disabled:opacity-50";

export function SupportSettings() {
  const qc = useQueryClient();
  const cfg = useSupportConfig().data;
  const settings = useQuery({ queryKey: ["admin", "support", "settings"], queryFn: () => api<Settings>("/admin/support/settings") });
  const channels = useQuery({ queryKey: ["admin", "support", "channels"], queryFn: () => api<Channels>("/admin/support/channels") });
  const agents = useQuery({ queryKey: ["admin", "support", "agents"], queryFn: () => api<{ items: { id: string; name: string; email: string; open: number; lastSeen: string | null }[] }>("/admin/support/agents") });
  const replies = useQuery({ queryKey: ["admin", "support", "replies"], queryFn: () => api<{ items: { id: string; title: string; body: string }[] }>("/admin/support/replies") });
  const deliveries = useQuery({ queryKey: ["admin", "support", "deliveries"], queryFn: () => api<{ items: { id: string; channel: string; status: string; attempts: number; error: string | null; to: string; title: string; at: string }[] }>("/admin/support/deliveries") });
  const [f, setF] = useState<Settings | null>(null);
  const [holidays, setHolidays] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reply, setReply] = useState({ title: "", body: "" });
  useEffect(() => { if (settings.data) { setF(settings.data); setHolidays(settings.data.holidays.join("\n")); } }, [settings.data]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!f) return;
    setMsg(null); setErr(null);
    try {
      await api("/admin/support/settings", { method: "PUT", body: { ...f, holidays: holidays.split(/\s+/).filter(Boolean) } });
      setMsg("Settings saved.");
      void qc.invalidateQueries({ queryKey: ["admin", "support"] });
      void qc.invalidateQueries({ queryKey: ["support", "config"] });
    } catch (x) { setErr(x instanceof Error ? x.message : "Could not save"); }
  };
  const ch = channels.data;
  const row = (name: string, c: Channel | undefined, extra?: string | null) => (
    <li className="flex flex-wrap items-start justify-between gap-2 py-1.5">
      <span className="font-semibold">{name}</span>
      <span className={`text-right ${c?.connected ? "text-green-700" : "text-ink-600"}`} data-testid={`channel-${name.toLowerCase().replace(/\W+/g, "-")}`}>
        {c?.connected ? "Connected" : c ? `Not set up. Missing: ${c.missing.join(", ")}` : "…"}
        {extra ? <span className="block break-all text-xs text-ink-600">{extra}</span> : null}
      </span>
    </li>
  );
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
        <h3 className="t-body font-semibold">Channels</h3>
        <p className="t-meta text-ink-600">Provider keys are server settings in Vercel and are never shown or edited here.</p>
        <ul className="divide-y divide-hairline text-sm">
          {row("WhatsApp Business", ch?.whatsapp, ch?.whatsapp.webhook ? `Webhook: ${ch.whatsapp.webhook}${ch.whatsapp.template ? ` · template ${ch.whatsapp.template}` : ""}` : null)}
          {row("Calling from the website", ch?.voice, ch?.voice.twiml ? `TwiML app Voice URL: ${ch.voice.twiml}` : null)}
          {row("Browser push", ch?.push)}
          {row("Email", ch?.email)}
        </ul>
        {ch?.calls.length ? <p className="t-meta text-ink-600">Recent calls: {ch.calls.map((c) => `${c.status}${c.durationSec ? ` (${c.durationSec}s)` : ""}`).join(", ")}</p> : null}
      </section>

      <section className={box} aria-label="Agents">
        <h3 className="t-body font-semibold">Agents and workload</h3>
        <ul className="divide-y divide-hairline text-sm">
          {agents.data?.items.map((a) => <li key={a.id} className="flex justify-between py-1.5"><span>{a.name}</span><span className="text-ink-600">{a.open} open · {a.lastSeen ? `seen ${new Date(a.lastSeen).toLocaleString()}` : "not seen yet"}</span></li>)}
        </ul>
      </section>

      <section className={box} aria-label="Notification deliveries">
        <div className="flex items-center justify-between">
          <h3 className="t-body font-semibold">Notification deliveries</h3>
          <button type="button" onClick={() => void api<{ sent: number; failed: number; retrying: number }>("/admin/support/deliveries/run", { method: "POST" }).then((r) => { setMsg(`Queue run: ${r.sent} sent, ${r.retrying} retrying, ${r.failed} failed.`); void deliveries.refetch(); })} className="rounded-pill border border-hairline px-3 py-1 t-meta font-semibold">Retry waiting now</button>
        </div>
        <p className="t-meta text-ink-600">Sent means the provider accepted it. Whether a phone showed it or played a sound is up to the device.</p>
        {deliveries.data?.items.length ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead><tr className="text-left text-ink-600"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Channel</th><th className="py-1 pr-3">To</th><th className="py-1 pr-3">Status</th><th className="py-1">Error</th></tr></thead>
              <tbody>{deliveries.data.items.map((d) => <tr key={d.id} className="border-t border-hairline align-top"><td className="whitespace-nowrap py-1 pr-3">{new Date(d.at).toLocaleString()}</td><td className="py-1 pr-3">{d.channel.toLowerCase()}</td><td className="break-all py-1 pr-3">{d.to}</td><td className="py-1 pr-3">{d.status.toLowerCase()} ({d.attempts})</td><td className="py-1 text-ink-600">{d.error ?? ""}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="t-meta text-ink-600">No deliveries yet.</p>}
      </section>
    </div>
  );
}
