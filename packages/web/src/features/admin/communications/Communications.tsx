/**
 * Admin > Communications: WhatsApp Business, website calling, browser push and the retry queue. A channel shows
 * "On" only when its server settings exist, a check against the real provider passed, and staff switched it on.
 * Provider keys are server settings in Vercel: their values are never shown or edited here.
 */
import { Fragment, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { can, type AdminRole, type CommChannelDto, type CommJobDto, type CommRunDto } from "@lazaada/shared";
import { api } from "../../../lib/api";
import { useAuth } from "../../../providers/AuthProvider";
import { ErrorCard } from "../../../components/ui/States";
import { inputCls } from "../cells";

interface Setup { whatsappWebhook: string | null; whatsappPhoneNumberId: string | null; whatsappBusinessAccountId: string | null; twimlUrl: string | null; cronPath: string }
const box = "space-y-3 rounded-card border border-hairline bg-surface p-4";
const small = "rounded-pill border border-hairline px-3 py-1 t-meta font-semibold disabled:opacity-50";
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

function status(c: CommChannelDto): { text: string; cls: string } {
  if (!c.configured) return { text: "Not set up", cls: "bg-ink-100 text-ink-700" };
  if (c.enabled) return { text: "On", cls: "bg-green-100 text-green-800" };
  if (c.canEnable) return { text: "Checked, switched off", cls: "bg-amber-100 text-amber-800" };
  return { text: "Off", cls: "bg-ink-100 text-ink-700" };
}

function ChannelCard({ c, setup, mayChange, onChanged }: { c: CommChannelDto; setup: Setup | undefined; mayChange: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [to, setTo] = useState("");
  const s = status(c);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(false); onChanged(); }
  };
  const verify = () => act(async () => {
    const r = await api<{ ok: boolean; error: string | null }>(`/admin/communications/channels/${c.channel}/verify`, { method: "POST" });
    if (!r.ok) throw new Error(r.error ?? "The check failed");
    return "Check passed. You can switch it on in the next 15 minutes.";
  });
  const toggle = (enabled: boolean) => act(async () => {
    await api(`/admin/communications/channels/${c.channel}`, { method: "PUT", body: { enabled } });
    return enabled ? "Switched on." : "Switched off.";
  });
  const testWhatsApp = (e: FormEvent) => { e.preventDefault(); void act(async () => {
    const r = await api<{ status: string; error: string | null }>("/admin/communications/whatsapp/test", { method: "POST", body: { to } });
    if (r.status !== "sent") throw new Error(r.error ?? `Not sent (${r.status})`);
    return "Meta accepted the test message. Delivery updates arrive through the webhook.";
  }); };
  const testPush = () => act(async () => {
    const r = await api<{ status: string; error: string | null }>("/admin/communications/push/test", { method: "POST" });
    if (r.status !== "SENT") throw new Error(r.error ?? `Not sent (${r.status})`);
    return "The push service accepted it. It should appear on this device in a moment.";
  });
  const details = Object.entries(c.details);
  return (
    <section className={box} aria-label={c.label} data-testid={`channel-${c.channel}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="t-body font-semibold">{c.label}</h3>
        <span className={`rounded-pill px-2.5 py-0.5 t-meta font-semibold ${s.cls}`} data-testid={`status-${c.channel}`}>{s.text}</span>
      </div>
      {c.missing.length ? <p className="t-meta text-ink-600">Missing server settings (add them in Vercel): <span className="font-mono">{c.missing.join(", ")}</span></p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 t-meta">
        <dt className="text-ink-600">Last check passed</dt><dd>{when(c.verifiedAt)}</dd>
        <dt className="text-ink-600">Last success</dt><dd>{when(c.lastSuccessAt)}</dd>
        <dt className="text-ink-600">Last error</dt><dd className="break-words">{c.lastError ? `${c.lastError} (${when(c.lastErrorAt)})` : "none"}</dd>
        {details.map(([k, v]) => <Fragment key={k}><dt className="text-ink-600">{k.replace(/([A-Z])/g, " $1").toLowerCase()}</dt><dd className="break-all">{String(v)}</dd></Fragment>)}
        {c.channel === "WHATSAPP" && setup ? (
          <>
            <dt className="text-ink-600">phone number id</dt><dd className="break-all">{setup.whatsappPhoneNumberId ?? "not set"}</dd>
            <dt className="text-ink-600">business account id</dt><dd className="break-all">{setup.whatsappBusinessAccountId ?? "not set"}</dd>
            <dt className="text-ink-600">webhook to register</dt><dd className="break-all">{setup.whatsappWebhook ?? "set APP_ORIGIN"}</dd>
          </>
        ) : null}
        {c.channel === "VOICE" && setup ? <><dt className="text-ink-600">TwiML app Voice URL</dt><dd className="break-all">{setup.twimlUrl ?? "set APP_ORIGIN"}</dd></> : null}
      </dl>
      <p className="t-meta text-ink-600" data-testid={`stats-${c.channel}`}>
        {Object.keys(c.stats).length ? Object.entries(c.stats).map(([k, v]) => `${k.replace(/([A-Z0-9]+)/g, " $1").toLowerCase()}: ${v}`).join(" · ") : "No activity in the last 7 days."}
      </p>
      {mayChange ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy || !c.configured} onClick={() => void verify()} className={small}>Check connection</button>
          {c.enabled
            ? <button type="button" disabled={busy} onClick={() => void toggle(false)} className={small}>Switch off</button>
            : <button type="button" disabled={busy || !c.canEnable} onClick={() => void toggle(true)} className={`${small} ${c.canEnable ? "border-green-600 text-green-700" : ""}`} title={c.canEnable ? undefined : "Run a successful check first"}>Switch on</button>}
          {c.channel === "PUSH" && c.enabled ? <button type="button" disabled={busy} onClick={() => void testPush()} className={small}>Send a test to this browser</button> : null}
        </div>
      ) : <p className="t-meta text-ink-600">Only staff who can manage settings can check, switch or test channels.</p>}
      {mayChange && c.channel === "WHATSAPP" && c.enabled ? (
        <form onSubmit={testWhatsApp} className="flex flex-wrap items-end gap-2">
          <label className="t-meta">Send the test template to<input value={to} onChange={(e) => setTo(e.target.value)} placeholder="+233…" className={`${inputCls} mt-0.5 block w-48`} /></label>
          <button type="submit" disabled={busy || to.trim().length < 8} className={small}>Send test</button>
        </form>
      ) : null}
      {msg ? <p role={msg.ok ? "status" : "alert"} className={`t-meta ${msg.ok ? "text-green-700" : "text-mall"}`}>{msg.text}</p> : null}
    </section>
  );
}

export function Communications() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const mayChange = can(user?.adminRole as AdminRole | null | undefined, "settings:manage");
  const [jobStatus, setJobStatus] = useState("all");
  const [jobSource, setJobSource] = useState("all");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const channels = useQuery({ queryKey: ["admin", "comm", "channels"], queryFn: () => api<{ items: CommChannelDto[]; setup: Setup }>("/admin/communications/channels"), refetchInterval: 30_000 });
  const jobs = useQuery({ queryKey: ["admin", "comm", "jobs", jobStatus, jobSource], queryFn: () => api<{ items: CommJobDto[] }>(`/admin/communications/jobs?status=${jobStatus}&source=${jobSource}`), refetchInterval: 15_000 });
  const runs = useQuery({ queryKey: ["admin", "comm", "runs"], queryFn: () => api<{ items: CommRunDto[] }>("/admin/communications/runs"), refetchInterval: 30_000 });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "comm"] });
  const jobAction = async (j: CommJobDto, action: "retry" | "cancel") => {
    setMsg(null);
    try {
      const r = await api<{ status: string; error?: string | null }>(`/admin/communications/jobs/${j.id}/${action}`, { method: "POST", body: { source: j.source } });
      setMsg({ ok: true, text: action === "cancel" ? "Cancelled." : `Sent again: now ${r.status}${r.error ? ` (${r.error})` : ""}.` });
    } catch (e) { setMsg({ ok: false, text: errText(e) }); }
    refresh();
  };
  const runNow = async () => {
    setMsg(null);
    try {
      const r = await api<{ ok: boolean; skipped?: string }>("/admin/communications/runs", { method: "POST" });
      setMsg({ ok: r.ok, text: r.skipped ?? (r.ok ? "Retry run finished." : "The run failed; see the run list.") });
    } catch (e) { setMsg({ ok: false, text: errText(e) }); }
    refresh();
  };
  return (
    <div className="space-y-4">
      <h2 className="t-title text-ink-900">Communications</h2>
      <p className="t-meta text-ink-600">Each channel needs its server settings, a passing check against the provider, and then switching on. Secrets are kept in Vercel and never shown here.</p>
      {channels.isError ? <ErrorCard onRetry={() => void channels.refetch()} /> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {channels.data?.items.map((c) => <ChannelCard key={c.channel} c={c} setup={channels.data?.setup} mayChange={mayChange} onChanged={refresh} />)}
      </div>

      <section className={box} aria-label="Retry queue">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="t-body font-semibold">Retry queue</h3>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Status" value={jobStatus} onChange={(e) => setJobStatus(e.target.value)} className={inputCls}>
              {["all", "waiting", "failed", "sent", "cancelled"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select aria-label="Source" value={jobSource} onChange={(e) => setJobSource(e.target.value)} className={inputCls}>
              <option value="all">all</option><option value="NOTIFICATION">notifications</option><option value="WHATSAPP">WhatsApp</option>
            </select>
            {mayChange ? <button type="button" onClick={() => void runNow()} className={small}>Run retries now</button> : null}
          </div>
        </div>
        <p className="t-meta text-ink-600">Sent means the provider accepted it. A WhatsApp message that may already have gone out (a time-out, or a run that stopped) is never resent by itself: check WhatsApp, then send it again here if it did not arrive.</p>
        {msg ? <p role={msg.ok ? "status" : "alert"} className={`t-meta ${msg.ok ? "text-green-700" : "text-mall"}`}>{msg.text}</p> : null}
        {jobs.data?.items.length ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead><tr className="text-left text-ink-600"><th className="py-1 pr-3">Updated</th><th className="py-1 pr-3">Channel</th><th className="py-1 pr-3">What</th><th className="py-1 pr-3">To</th><th className="py-1 pr-3">Status</th><th className="py-1 pr-3">Next try</th><th className="py-1 pr-3">Error</th><th className="py-1" /></tr></thead>
              <tbody>
                {jobs.data.items.map((j) => (
                  <tr key={`${j.source}-${j.id}`} className="border-t border-hairline align-top" data-testid="comm-job">
                    <td className="whitespace-nowrap py-1 pr-3">{new Date(j.updatedAt).toLocaleString()}</td>
                    <td className="py-1 pr-3">{j.channel.toLowerCase()}</td>
                    <td className="py-1 pr-3">{j.reference}</td>
                    <td className="break-all py-1 pr-3">{j.to}</td>
                    <td className="whitespace-nowrap py-1 pr-3">{j.status} ({j.attempts})</td>
                    <td className="whitespace-nowrap py-1 pr-3">{j.canCancel ? new Date(j.nextAttemptAt).toLocaleTimeString() : ""}</td>
                    <td className="py-1 pr-3 text-ink-600">{j.lastError ?? ""}</td>
                    <td className="whitespace-nowrap py-1">
                      {mayChange && j.canRetry ? <button type="button" onClick={() => void jobAction(j, "retry")} className={small}>Send again</button> : null}
                      {mayChange && j.canCancel ? <button type="button" onClick={() => void jobAction(j, "cancel")} className={small}>Cancel</button> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="t-meta text-ink-600">{jobs.isLoading ? "Loading…" : "Nothing here."}</p>}
      </section>

      <section className={box} aria-label="Retry runs">
        <h3 className="t-body font-semibold">Recent retry runs</h3>
        {runs.data?.items.length ? (
          <ul className="divide-y divide-hairline text-sm">
            {runs.data.items.map((r) => {
              const sum = r.summary as { skipped?: string; notifications?: { sent: number; retrying: number; failed: number }; whatsapp?: { sent: number; retrying: number; failed: number } } | null;
              return (
                <li key={r.id} className="flex flex-wrap justify-between gap-2 py-1.5" data-testid="comm-run">
                  <span>{new Date(r.startedAt).toLocaleString()} · {r.trigger}</span>
                  <span className={r.ok === false ? "text-mall" : "text-ink-600"}>
                    {r.ok === false ? `failed: ${r.error ?? ""}` : r.finishedAt === null ? "running" : sum?.skipped ? `skipped: ${sum.skipped}`
                      : `notifications ${sum?.notifications?.sent ?? 0} sent, ${sum?.notifications?.retrying ?? 0} retrying, ${sum?.notifications?.failed ?? 0} failed · WhatsApp ${sum?.whatsapp?.sent ?? 0} sent, ${sum?.whatsapp?.retrying ?? 0} retrying, ${sum?.whatsapp?.failed ?? 0} failed`}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : <p className="t-meta text-ink-600">No runs yet.</p>}
      </section>
    </div>
  );
}
