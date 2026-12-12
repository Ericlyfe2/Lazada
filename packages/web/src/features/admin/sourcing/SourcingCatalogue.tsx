import { useState } from "react";
import { useSearchParams } from "react-router";
import { ErrorCard } from "../../../components/ui/States";
import { Pager, Table, inputCls } from "../cells";
import { useCan, usePagedList } from "../hooks";
import { Btn, Card, Loading, Note, StatusBadge, label, money, rateText, useAction, useSourcing, when } from "./common";

interface Row { id: string; supplierId: string; supplier: string; externalId: string; title: string; brand: string | null; categoryPath: string | null; currency: string; status: string; statusReason: string | null; productId: string | null; image: string | null; variants: number; costFromMinor: string | null; updatedAt: string }
interface Detail {
  id: string; title: string; description: string; status: string; statusReason: string | null; currency: string; productId: string | null; sourceUrl: string | null; shipDaysMin: number | null; shipDaysMax: number | null; supplier: { name: string; verification: string };
  variants: { id: string; name: string; sku: string | null; costMinor: string; currency: string; stock: number | null; stockAt: string | null; offers: { id: string; active: boolean; landedMinor: string | null; retailMinor: string | null; marginBps: number | null; calcs: { id: string; fxScaled: string; fxSource: string; retailMinor: string; marginBps: number; createdAt: string; outcome: string }[] }[] }[];
}
const STATUSES = ["DISCOVERED", "NEEDS_REVIEW", "IMPORTED", "PUBLISHED", "OUT_OF_STOCK", "PRICE_REVIEW", "SUPPLIER_UNAVAILABLE", "SUSPENDED", "ARCHIVED", "IMPORT_FAILED", "REJECTED"];

function DetailPanel({ id, mayManage, onClose }: { id: string; mayManage: boolean; onClose: () => void }) {
  const q = useSourcing<Detail>(`/products/${id}`);
  const act = useAction();
  const d = q.data;
  const post = (path: string, body: unknown, done: string) => void act.run("POST", `/products/${id}${path}`, body, done);
  return (
    <Card title={d?.title ?? "Loading…"} aside={<Btn kind="ghost" onClick={onClose}>Close</Btn>}>
      {!d ? <Loading /> : (
        <div className="space-y-3">
          <p className="t-meta text-ink-600">{d.supplier.name} · <StatusBadge status={d.status} />{d.statusReason ? ` ${d.statusReason}` : ""}</p>
          {d.shipDaysMin ? <p className="t-meta text-ink-600">Supplier reports delivery in {d.shipDaysMin}{d.shipDaysMax && d.shipDaysMax !== d.shipDaysMin ? `–${d.shipDaysMax}` : ""} days. Delivery to the US is not confirmed until a shipping quote exists.</p> : null}
          <Table caption="Variants, supplier cost and shop price" head={["Variant", "Supplier cost", "Stock", "Landed cost", "Shop price", "Margin"]}>
            {d.variants.map((v) => {
              const o = v.offers[0];
              return (
                <tr key={v.id}>
                  <td className="px-2">{v.name}{v.sku ? <span className="t-meta text-ink-600"> · {v.sku}</span> : null}</td><td className="px-2 tabular-nums">{money(v.costMinor, v.currency)}</td>
                  <td className="px-2 tabular-nums">{v.stock === null ? "unknown" : v.stock}{v.stockAt ? <span className="t-meta block text-ink-600">{when(v.stockAt)}</span> : null}</td>
                  <td className="px-2 tabular-nums">{money(o?.landedMinor)}</td><td className="px-2 tabular-nums">{money(o?.retailMinor)}</td><td className="px-2 tabular-nums">{o?.marginBps == null ? "—" : `${(o.marginBps / 100).toFixed(1)}%`}</td>
                </tr>
              );
            })}
          </Table>
          {d.variants.some((v) => v.offers[0]?.calcs.length) ? (
            <details><summary className="t-body cursor-pointer font-semibold">Price history</summary>
              <ul className="t-meta mt-1 space-y-1">
                {d.variants.flatMap((v) => (v.offers[0]?.calcs ?? []).map((c) => <li key={c.id}>{v.name}: shop price {money(c.retailMinor)} at {c.marginBps / 100}% margin, rate USD{rateText(c.fxScaled)} ({c.fxSource}), {when(c.createdAt)}</li>))}
              </ul></details>
          ) : null}
          {mayManage ? (
            <div className="flex flex-wrap gap-2">
              {!d.productId && d.status !== "IMPORT_FAILED" ? <><Btn onClick={() => post("/import", { publish: false }, "Imported as a draft.")} disabled={act.busy}>Import as draft</Btn><Btn kind="ghost" onClick={() => post("/import", { publish: true }, "Imported. It goes on sale only if the supplier is verified and nothing needs review.")} disabled={act.busy}>Import and publish</Btn></> : null}
              {d.productId && d.status !== "PUBLISHED" && d.status !== "PRICE_REVIEW" ? <Btn onClick={() => post("/publish", { live: true }, "Product is on sale.")} disabled={act.busy}>Put on sale</Btn> : null}
              {d.productId && d.status === "PUBLISHED" ? <Btn kind="ghost" onClick={() => post("/publish", { live: false }, "Taken off sale (kept as a draft).")} disabled={act.busy}>Take off sale</Btn> : null}
              {d.status === "PRICE_REVIEW" ? <Btn onClick={() => post("/action", { action: "approve-price" }, "New price approved and applied.")} disabled={act.busy}>Approve new price</Btn> : null}
              {d.productId ? <Btn kind="ghost" onClick={() => post("/action", { action: "reprice" }, "Price and stock refreshed.")} disabled={act.busy}>Recalculate price</Btn> : null}
              {d.status === "ARCHIVED" || d.status === "SUSPENDED" || d.status === "REJECTED" ? <Btn kind="ghost" onClick={() => post("/action", { action: "restore" }, "Restored.")} disabled={act.busy}>Restore</Btn> : <><Btn kind="danger" onClick={() => post("/action", { action: "suspend" }, "Suspended and taken off sale.")} disabled={act.busy}>Suspend</Btn><Btn kind="danger" onClick={() => post("/action", { action: "archive" }, "Archived.")} disabled={act.busy}>Archive</Btn><Btn kind="danger" onClick={() => { if (window.confirm("Reject this listing? It comes off sale and later supplier updates will not bring it back.")) post("/action", { action: "reject" }, "Rejected."); }} disabled={act.busy}>Reject</Btn></>}
            </div>
          ) : null}
          <Note note={act.note} />
        </div>
      )}
    </Card>
  );
}

export function SourcingCatalogue() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const status = params.get("status") ?? "";
  const supplierId = params.get("supplier") ?? "";
  const imported = params.get("imported") ?? "";
  const mayManage = useCan("sourcing:manage");
  const suppliers = useSourcing<{ items: { id: string; name: string }[] }>("/suppliers");
  const list = usePagedList<Row>("sourcing/products", { q, status, supplierId, imported });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const bulk = useAction();
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); setPicked(new Set()); };
  const rows = list.data?.items ?? [];
  const [category, setCategory] = useState("");
  const categories = [...new Set(rows.flatMap((r) => (r.categoryPath ? [r.categoryPath] : [])))];
  const importAll = (publish: boolean) => {
    const what = category.trim() ? `in “${category.trim()}”` : "from this supplier";
    if (window.confirm(`Queue every product not yet imported ${what} (up to 200 at a time)${publish ? " and publish those that pass the checks" : " as drafts"}?`)) {
      void bulk.run("POST", "/products/import-matching", { supplierId, publish, ...(category.trim() ? { categoryPath: category.trim() } : {}) }, "Import queued. Run it again for any left over.");
    }
  };
  const chosen = rows.filter((r) => picked.has(r.id));
  const oneSupplier = new Set(chosen.map((r) => r.supplierId)).size === 1;
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <>
      <Card title="Supplier catalogue">
        <p className="t-meta mb-3 text-ink-600">Everything suppliers have sent. Nothing here is on sale until you import it. Pick products and queue an import, or open one to see its costs and price history.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-0.5"><label htmlFor="cq" className="t-meta block font-semibold">Search</label><input id="cq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title, brand or supplier id" className={`${inputCls} w-52`} /></div>
          <div className="space-y-0.5"><label htmlFor="cs" className="t-meta block font-semibold">Supplier</label>
            <select id="cs" value={supplierId} onChange={(e) => set("supplier", e.target.value)} className={inputCls}><option value="">All suppliers</option>{suppliers.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
          <div className="space-y-0.5"><label htmlFor="cst" className="t-meta block font-semibold">Stage</label>
            <select id="cst" value={status} onChange={(e) => set("status", e.target.value)} className={inputCls}><option value="">Any stage</option>{STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></div>
          <div className="space-y-0.5"><label htmlFor="ci" className="t-meta block font-semibold">Import</label>
            <select id="ci" value={imported} onChange={(e) => set("imported", e.target.value)} className={inputCls}><option value="">All</option><option value="no">Not imported</option><option value="yes">Imported</option></select></div>
        </div>
      </Card>
      {mayManage && supplierId ? (
        <Card title="Import everything waiting from this supplier">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-0.5"><label htmlFor="cat" className="t-meta block font-semibold">Supplier category (empty for all)</label><input id="cat" list="cat-list" value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputCls} w-64`} /><datalist id="cat-list">{categories.map((c) => <option key={c} value={c} />)}</datalist></div>
            <Btn disabled={bulk.busy} onClick={() => importAll(false)}>Import all as drafts</Btn>
            <Btn kind="ghost" disabled={bulk.busy} onClick={() => importAll(true)}>Import all and publish</Btn>
            {chosen.length === 0 ? <Note note={bulk.note} /> : null}
          </div>
        </Card>
      ) : null}
      {mayManage && chosen.length > 0 ? (
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <span className="t-body font-semibold">{chosen.length} selected</span>
            <Btn disabled={!oneSupplier || bulk.busy} title={oneSupplier ? "" : "Choose products from one supplier"} onClick={() => void bulk.run("POST", "/products/import-batch", { supplierId: chosen[0]!.supplierId, ids: chosen.map((r) => r.id), publish: false }, "Import queued as drafts. Watch it in Jobs and logs.")}>Queue import as drafts</Btn>
            <Btn kind="ghost" disabled={!oneSupplier || bulk.busy} onClick={() => void bulk.run("POST", "/products/import-batch", { supplierId: chosen[0]!.supplierId, ids: chosen.map((r) => r.id), publish: true }, "Import queued. Only products from a verified supplier with nothing to review go on sale.")}>Queue import and publish</Btn>
            {!oneSupplier ? <span className="t-meta text-mall">Choose products from one supplier.</span> : null}
            <Note note={bulk.note} />
          </div>
        </Card>
      ) : null}
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        rows.length === 0 ? <Card><p className="t-body text-ink-600">No products match. Run a catalogue sync from Suppliers, or change the filters.</p></Card> : (
          <Table caption="Supplier products" head={["", "Product", "Supplier", "Category", "Cost from", "Stage", ""]}>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="px-2">{mayManage && !r.productId && r.status !== "IMPORT_FAILED" ? <input type="checkbox" aria-label={`Select ${r.title}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} /> : null}</td>
                <td className="px-2"><div className="flex items-center gap-2">{r.image ? <img src={r.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-10 w-10 shrink-0 rounded object-cover" /> : <span className="h-10 w-10 shrink-0 rounded bg-[#f1f1f1]" />}<span className="min-w-0"><span className="block truncate font-semibold">{r.title}</span><span className="t-meta text-ink-600">{r.brand ?? "No brand"} · {r.variants} variant{r.variants === 1 ? "" : "s"}</span></span></div></td>
                <td className="px-2">{r.supplier}</td><td className="t-meta px-2 text-ink-600">{r.categoryPath ?? "—"}</td><td className="px-2 tabular-nums">{money(r.costFromMinor, r.currency)}</td>
                <td className="px-2"><StatusBadge status={r.status} />{r.statusReason ? <span className="t-meta block max-w-56 text-ink-600">{r.statusReason}</span> : null}</td>
                <td className="px-2"><Btn kind="ghost" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? "Hide" : "Open"}</Btn></td>
              </tr>
            ))}
          </Table>
        )
      ) : <Loading />}
      <Pager data={list.data} noun="products" onPage={list.setPage} />
      {open ? <DetailPanel id={open} mayManage={mayManage} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
