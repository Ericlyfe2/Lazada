import { useState } from "react";
import { ErrorCard } from "../../../components/ui/States";
import { Pager, Table, inputCls } from "../cells";
import { useCan, usePagedList } from "../hooks";
import { Badge, Btn, Card, Loading, Note, StatusBadge, useAction, useSourcing, when } from "./common";

interface Row { id: string; supplierProductId: string; product: string; supplier: string; variant: string; sku: string | null; reported: number | null; reportedAt: string | null; sellable: number; status: string }

export function SourcingStock() {
  const [q, setQ] = useState("");
  const [state, setState] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const list = usePagedList<Row>("sourcing/inventory", { q, state, supplierId });
  const suppliers = useSourcing<{ items: { id: string; name: string; capabilities: Record<string, boolean> }[] }>("/suppliers");
  const mayManage = useCan("sourcing:manage");
  const act = useAction();
  const meta = list.data as unknown as { freshHours?: number; buffer?: number } | undefined;
  return (
    <>
      <Card title="Stock from suppliers">
        <p className="t-meta mb-3 text-ink-600">"Reported" is what the supplier last said. "Can sell" is what the shop shows: unknown or old stock counts as zero{meta?.buffer !== undefined ? `, and ${meta.buffer} unit${meta.buffer === 1 ? " is" : "s are"} held back from every figure` : ""}. Stock older than {meta?.freshHours ?? 24} hours is treated as unknown until the next sync.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-0.5"><label htmlFor="sq" className="t-meta block font-semibold">Search</label><input id="sq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Product title" className={`${inputCls} w-48`} /></div>
          <div className="space-y-0.5"><label htmlFor="ss" className="t-meta block font-semibold">Supplier</label><select id="ss" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputCls}><option value="">All suppliers</option>{suppliers.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
          <div className="space-y-0.5"><label htmlFor="sst" className="t-meta block font-semibold">Freshness</label><select id="sst" value={state} onChange={(e) => setState(e.target.value)} className={inputCls}><option value="">All</option><option value="fresh">Fresh</option><option value="stale">Out of date</option><option value="unknown">Not reported</option></select></div>
        </div>
        {mayManage && suppliers.data ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {suppliers.data.items.filter((s) => s.capabilities["stock"]).map((s) => <Btn key={s.id} kind="ghost" disabled={act.busy} onClick={() => void act.run("POST", `/suppliers/${s.id}/jobs`, { kind: "STOCK_SYNC" }, `Stock sync queued for ${s.name}.`)}>Sync {s.name}</Btn>)}
            <Note note={act.note} />
          </div>
        ) : null}
      </Card>
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {!list.data ? <Loading /> : list.data.items.length === 0 ? <Card><p className="t-body text-ink-600">No imported supplier products have stock figures yet.</p></Card> : (
        <Table caption="Supplier stock" head={["Product", "Supplier", "Variant", "Reported", "Can sell", "Checked", "Stage"]}>
          {list.data.items.map((r) => (
            <tr key={r.id}>
              <td className="px-2 font-semibold">{r.product}</td><td className="px-2">{r.supplier}</td><td className="px-2">{r.variant}</td>
              <td className="px-2 tabular-nums">{r.reported === null ? <Badge tone="gold">not reported</Badge> : r.reported}</td><td className="px-2 tabular-nums font-semibold">{r.sellable}</td>
              <td className="t-meta px-2 text-ink-600">{when(r.reportedAt)}</td><td className="px-2"><StatusBadge status={r.status} /></td>
            </tr>
          ))}
        </Table>
      )}
      <Pager data={list.data} noun="stock lines" onPage={list.setPage} />
    </>
  );
}
