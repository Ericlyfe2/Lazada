import { useState } from "react";
import { useSearchParams } from "react-router";
import { Pager, Table, inputCls } from "../cells";
import { useCan, usePagedList } from "../hooks";
import { Badge, Btn, Card, Loading, Note, Tabs, useAction, useSourcing } from "./common";

interface MapData { maps: { id: string; supplierId: string; externalCategory: string; categoryId: string }[]; unmapped: { supplierId: string; supplier: string; path: string; products: number }[]; categories: { id: string; name: string }[] }
interface Dup {
  id: string; confidence: string; score: number; reason: string; state: string;
  incoming: { id: string; title: string; brand: string | null; supplier: string; image: string | null; variants: { id: string; name: string }[] };
  existing: { id: string; title: string; brand: string | null; status: string; variants: { id: string; name: string }[]; images: { url: string }[] } | null;
}

function Mapping({ mayManage }: { mayManage: boolean }) {
  const q = useSourcing<MapData>("/category-map");
  const act = useAction();
  const [pick, setPick] = useState<Record<string, string>>({});
  if (!q.data) return <Loading />;
  const cat = (id: string) => q.data.categories.find((c) => c.id === id)?.name ?? "—";
  return (
    <>
      <Card title="Categories waiting for a match">
        <p className="t-meta mb-2 text-ink-600">A supplier category with no match can't be guessed safely. Choose where its products belong, then import them again. A match is remembered for every later sync.</p>
        {q.data.unmapped.length === 0 ? <p className="t-body text-ink-600">Nothing is waiting. Every supplier category is matched.</p> : (
          <ul className="space-y-2">
            {q.data.unmapped.map((u) => {
              const key = `${u.supplierId}|${u.path}`;
              return (
                <li key={key} className="flex flex-wrap items-center gap-2">
                  <span className="t-body min-w-0 flex-1"><span className="font-semibold">{u.path}</span><span className="t-meta block text-ink-600">{u.supplier} · {u.products} product{u.products === 1 ? "" : "s"}</span></span>
                  {mayManage ? <>
                    <select aria-label={`Category for ${u.path}`} value={pick[key] ?? ""} onChange={(e) => setPick({ ...pick, [key]: e.target.value })} className={inputCls}><option value="">Choose a category</option>{q.data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    <Btn disabled={!pick[key] || act.busy} onClick={() => void act.run("PUT", "/category-map", { supplierId: u.supplierId, externalCategory: u.path, categoryId: pick[key] }, `Matched ${u.path}.`)}>Save match</Btn>
                  </> : null}
                </li>
              );
            })}
          </ul>
        )}
        <Note note={act.note} />
      </Card>
      <Card title="Saved matches">
        {q.data.maps.length === 0 ? <p className="t-body text-ink-600">No saved matches yet. Exact category names are matched automatically.</p> : (
          <Table caption="Saved category matches" head={["Supplier category", "Lazaada category"]}>{q.data.maps.map((m) => <tr key={m.id}><td className="px-2">{m.externalCategory}</td><td className="px-2">{cat(m.categoryId)}</td></tr>)}</Table>
        )}
      </Card>
    </>
  );
}

function Duplicates({ mayManage }: { mayManage: boolean }) {
  const list = usePagedList<Dup>("sourcing/duplicates", { state: "PENDING" });
  const act = useAction();
  return (
    <>
      <Card title="Possible duplicates">
        <p className="t-meta text-ink-600">The same product from two suppliers should be one listing with two supply options, not two listings. A barcode match is certain; a similar name alone is only a hint, and differing sizes or colours are never merged.</p>
      </Card>
      {!list.data ? <Loading /> : list.data.items.length === 0 ? <Card><p className="t-body text-ink-600">No duplicates are waiting for a decision.</p></Card> : list.data.items.map((d) => (
        <Card key={d.id}>
          <div className="mb-2 flex flex-wrap items-center gap-2"><Badge tone={d.confidence === "EXACT" ? "red" : d.confidence === "LIKELY" ? "gold" : "grey"}>{d.confidence === "EXACT" ? "Certain match" : d.confidence === "LIKELY" ? "Likely match" : "Possible match"}</Badge><span className="t-meta text-ink-600">{d.reason}</span></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><p className="t-meta font-semibold">New from {d.incoming.supplier}</p><p className="t-body">{d.incoming.title}</p><p className="t-meta text-ink-600">{d.incoming.brand ?? "No brand"} · {d.incoming.variants.map((v) => v.name).join(", ")}</p></div>
            <div><p className="t-meta font-semibold">Already on Lazaada</p>{d.existing ? <><p className="t-body">{d.existing.title}</p><p className="t-meta text-ink-600">{d.existing.brand ?? "No brand"} · {d.existing.variants.map((v) => v.name).join(", ")}</p></> : <p className="t-body text-ink-600">That product no longer exists.</p>}</div>
          </div>
          {mayManage ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Btn disabled={!d.existing || act.busy} onClick={() => void act.run("POST", `/duplicates/${d.id}/merge`, {}, "Merged: it is now another supply option on the existing product.")}>Merge as another supplier</Btn>
              <Btn kind="ghost" disabled={act.busy} onClick={() => void act.run("POST", `/duplicates/${d.id}/separate`, undefined, "Kept as a separate product. Import it from the catalogue.")}>These are different products</Btn>
            </div>
          ) : null}
        </Card>
      ))}
      <Note note={act.note} />
      <Pager data={list.data} noun="duplicates" onPage={list.setPage} />
    </>
  );
}

export function SourcingReview() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "duplicates" ? "duplicates" : "mapping";
  const mayManage = useCan("sourcing:manage");
  return (
    <>
      <Tabs tabs={[["mapping", "Category mapping"], ["duplicates", "Duplicate review"]]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === "mapping" ? <Mapping mayManage={mayManage} /> : <Duplicates mayManage={mayManage} />}
    </>
  );
}
