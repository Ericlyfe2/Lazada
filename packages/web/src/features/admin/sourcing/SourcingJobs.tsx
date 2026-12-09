import { useState } from "react";
import { useSearchParams } from "react-router";
import { ErrorCard } from "../../../components/ui/States";
import { Pager, Table, inputCls } from "../cells";
import { useCan, usePagedList } from "../hooks";
import { Badge, Btn, Card, Loading, Note, StatusBadge, Tabs, label, useAction, useSourcing, when } from "./common";

interface Job { id: string; kind: string; status: string; supplier: string | null; done: number; failed: number; total: number | null; attempts: number; maxAttempts: number; error: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null; runAfter: string; cancelRequested: boolean }
interface Ev { id: string; level: string; kind: string; message: string; supplierId: string | null; createdAt: string }

const progress = (j: Job) => (j.total ? `${j.done + j.failed}/${j.total}` : `${j.done + j.failed}`);

function Jobs({ mayManage }: { mayManage: boolean }) {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const list = usePagedList<Job>("sourcing/jobs", { status });
  const act = useAction();
  return (
    <>
      <Card title="Sync jobs" aside={mayManage ? <Btn kind="ghost" disabled={act.busy} onClick={() => void act.run("POST", "/jobs/run", { seconds: 25 }, "Worked the queue for up to 25 seconds.")}>{act.busy ? "Working…" : "Run jobs now"}</Btn> : null}>
        <p className="t-meta mb-2 text-ink-600">Catalogue, stock and import jobs run in short steps and resume where they stopped. A failed job is retried with a growing delay; after {3} tries it stays here as failed until you retry or dismiss it. Only one catalogue sync and one stock sync can run per supplier at a time.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-0.5"><label htmlFor="js" className="t-meta block font-semibold">Show</label>
            <select id="js" value={status} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {}, { replace: true })} className={inputCls}><option value="">All jobs</option>{["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></div>
          <Note note={act.note} />
        </div>
      </Card>
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {!list.data ? <Loading /> : list.data.items.length === 0 ? <Card><p className="t-body text-ink-600">No jobs match.</p></Card> : (
        <Table caption="Sync jobs" head={["Job", "Supplier", "Status", "Progress", "Tries", "Started", "Result", ""]}>
          {list.data.items.map((j) => (
            <tr key={j.id}>
              <td className="px-2 font-semibold">{label(j.kind)}</td><td className="px-2">{j.supplier ?? "—"}</td>
              <td className="px-2"><StatusBadge status={j.status} />{j.cancelRequested && j.status === "RUNNING" ? <Badge tone="gold">cancelling</Badge> : null}</td>
              <td className="px-2 tabular-nums">{progress(j)}{j.failed ? <span className="t-meta text-mall"> ({j.failed} failed)</span> : null}</td><td className="px-2 tabular-nums">{j.attempts}/{j.maxAttempts}</td>
              <td className="t-meta px-2 text-ink-600">{when(j.startedAt ?? j.createdAt)}</td>
              <td className="t-meta max-w-64 px-2 text-ink-600">{j.error ? <span className="text-mall">{j.error}</span> : j.status === "QUEUED" && new Date(j.runAfter) > new Date() ? `Next try ${when(j.runAfter)}` : j.finishedAt ? `Finished ${when(j.finishedAt)}` : ""}</td>
              <td className="px-2">{mayManage ? (j.status === "QUEUED" || j.status === "RUNNING" ? <Btn kind="danger" disabled={act.busy} onClick={() => void act.run("POST", `/jobs/${j.id}/cancel`, undefined, "Cancel requested.")}>Cancel</Btn> : j.status === "FAILED" || j.status === "CANCELLED" ? <Btn kind="ghost" disabled={act.busy} onClick={() => void act.run("POST", `/jobs/${j.id}/retry`, undefined, "Queued to try again.")}>Retry</Btn> : null) : null}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pager data={list.data} noun="jobs" onPage={list.setPage} />
    </>
  );
}

function Log() {
  const [level, setLevel] = useState("");
  const [q, setQ] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const suppliers = useSourcing<{ items: { id: string; name: string }[] }>("/suppliers");
  const list = usePagedList<Ev>("sourcing/events", { level, q, supplierId });
  const name = (id: string | null) => suppliers.data?.items.find((s) => s.id === id)?.name ?? "";
  return (
    <>
      <Card title="Integration log">
        <p className="t-meta mb-2 text-ink-600">Everything the integrations did or refused to do. Secrets are removed before anything is written here.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-0.5"><label htmlFor="lq" className="t-meta block font-semibold">Search</label><input id="lq" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} w-48`} /></div>
          <div className="space-y-0.5"><label htmlFor="ll" className="t-meta block font-semibold">Level</label><select id="ll" value={level} onChange={(e) => setLevel(e.target.value)} className={inputCls}><option value="">All</option><option value="ERROR">Errors</option><option value="WARN">Warnings</option><option value="INFO">Information</option></select></div>
          <div className="space-y-0.5"><label htmlFor="ls" className="t-meta block font-semibold">Supplier</label><select id="ls" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputCls}><option value="">All</option>{suppliers.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
        </div>
      </Card>
      {!list.data ? <Loading /> : list.data.items.length === 0 ? <Card><p className="t-body text-ink-600">Nothing logged yet.</p></Card> : (
        <Table caption="Integration log" head={["When", "Level", "Supplier", "What happened"]}>
          {list.data.items.map((e) => <tr key={e.id}><td className="t-meta px-2 text-ink-600">{when(e.createdAt)}</td><td className="px-2"><StatusBadge status={e.level} /></td><td className="px-2">{name(e.supplierId) || "—"}</td><td className="px-2 break-words">{e.message}</td></tr>)}
        </Table>
      )}
      <Pager data={list.data} noun="log entries" onPage={list.setPage} />
    </>
  );
}

export function SourcingJobs() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "log" ? "log" : "jobs";
  const mayManage = useCan("sourcing:manage");
  return (
    <>
      <Tabs tabs={[["jobs", "Sync jobs"], ["log", "Integration log"]]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === "jobs" ? <Jobs mayManage={mayManage} /> : <Log />}
    </>
  );
}
