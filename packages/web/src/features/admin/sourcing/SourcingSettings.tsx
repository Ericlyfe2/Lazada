import { useEffect, useState } from "react";
import { ErrorCard } from "../../../components/ui/States";
import { inputCls } from "../cells";
import { useCan } from "../hooks";
import { Btn, Card, Loading, Note, useAction, useSourcing } from "./common";

interface Settings { importsPaused: boolean; autoImport: boolean; maxImportsPerRun: number; stockFreshHours: number; stockBuffer: number; priceReviewBps: number; discoverIntervalHours: number; stockIntervalHours: number; orderSyncIntervalHours: number; mirrorImages: boolean }

function NumberField({ id, text, hint, value, onChange, min, max }: { id: string; text: string; hint: string; value: number; onChange: (n: number) => void; min: number; max: number }) {
  return (
    <div className="space-y-0.5">
      <label htmlFor={id} className="t-body block font-semibold">{text}</label>
      <input id={id} type="number" inputMode="numeric" min={min} max={max} value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} className={`${inputCls} w-32 tabular-nums`} />
      <p className="t-meta text-ink-600">{hint}</p>
    </div>
  );
}

export function SourcingSettings() {
  const q = useSourcing<Settings>("/settings");
  const mayManage = useCan("sourcing:manage");
  const act = useAction();
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => { if (q.data && !s) setS(q.data); }, [q.data, s]);
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;
  if (!s) return <Loading />;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const valid = [s.maxImportsPerRun, s.stockFreshHours, s.stockBuffer, s.priceReviewBps, s.discoverIntervalHours, s.stockIntervalHours, s.orderSyncIntervalHours].every(Number.isFinite);
  return (
    <>
      {mayManage ? null : <p className="t-meta text-ink-600">Your role can view these settings but not change them.</p>}
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
        <Card title="Emergency stop">
          <p className="t-meta mb-2 text-ink-600">Pauses discovery, importing and stock sync for every supplier at once. Products already for sale stay for sale. To pause one supplier, use its card in Suppliers.</p>
          <label className="t-body flex items-center gap-2 font-semibold"><input type="checkbox" className="admin-switch" checked={s.importsPaused} onChange={(e) => set("importsPaused", e.target.checked)} />Pause all importing and syncing</label>
        </Card>
        <Card title="Automatic import">
          <label className="t-body flex items-center gap-2 font-semibold"><input type="checkbox" className="admin-switch" checked={s.autoImport} onChange={(e) => set("autoImport", e.target.checked)} />Import new products from verified suppliers automatically</label>
          <p className="t-meta mb-3 mt-1 text-ink-600">New products arrive as drafts. They only go on sale by themselves when that supplier is also set to publish automatically, which needs a verified supplier. Unverified suppliers never import on their own.</p>
          <NumberField id="max-imports" text="Most new products per run" hint="A cap per supplier sync, so a large catalogue cannot flood the marketplace in one go." value={s.maxImportsPerRun} onChange={(n) => set("maxImportsPerRun", n)} min={0} max={500} />
        </Card>
        <Card title="Stock and price safety">
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField id="fresh" text="Stock is trusted for (hours)" hint="Older supplier stock counts as unknown, and unknown stock cannot be sold." value={s.stockFreshHours} onChange={(n) => set("stockFreshHours", n)} min={1} max={336} />
            <NumberField id="buffer" text="Units held back" hint="Subtracted from every supplier stock figure so a late update cannot oversell." value={s.stockBuffer} onChange={(n) => set("stockBuffer", n)} min={0} max={1000} />
            <NumberField id="pricemove" text="Hold price changes of at least (basis points)" hint="1000 = 10%. A bigger supplier price move waits for your approval; the shop price stays as it was." value={s.priceReviewBps} onChange={(n) => set("priceReviewBps", n)} min={100} max={10000} />
          </div>
        </Card>
        <Card title="Schedules">
          <p className="t-meta mb-3 text-ink-600">Only suppliers switched to automatic sync are scheduled. The server runs due syncs once a day on the free hosting plan; "Run jobs now" in Jobs and logs works the queue on demand.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField id="disc" text="Catalogue sync every (hours)" hint="How often a supplier's catalogue is re-read." value={s.discoverIntervalHours} onChange={(n) => set("discoverIntervalHours", n)} min={1} max={336} />
            <NumberField id="stk" text="Stock sync every (hours)" hint="How often stock levels are re-checked." value={s.stockIntervalHours} onChange={(n) => set("stockIntervalHours", n)} min={1} max={168} />
            <NumberField id="ord" text="Order status check every (hours)" hint="How often orders placed through a supplier's API are asked for status and tracking. This runs for any connected supplier with orders in flight, whether or not scheduled catalogue sync is on." value={s.orderSyncIntervalHours} onChange={(n) => set("orderSyncIntervalHours", n)} min={1} max={168} />
          </div>
        </Card>
        <Card title="Product pictures">
          <label className="t-body flex items-center gap-2 font-semibold"><input type="checkbox" className="admin-switch" checked={s.mirrorImages} onChange={(e) => set("mirrorImages", e.target.checked)} />Copy supplier pictures into Lazaada's own storage</label>
          <p className="t-meta mt-1 text-ink-600">After a product is imported its pictures are downloaded (JPEG, PNG or WebP only, up to 5 MB each, checked by their real file type) and stored under Lazaada's address, so the shop no longer depends on the supplier's server. Pictures are stored as received: they are not resized. A picture that cannot be copied keeps its original address. This needs object storage to be set up on the server.</p>
        </Card>
        <div className="flex flex-wrap items-center gap-3">
          <Btn disabled={!valid || act.busy} onClick={() => void act.run("PUT", "/settings", { importsPaused: s.importsPaused, autoImport: s.autoImport, maxImportsPerRun: s.maxImportsPerRun, stockFreshHours: s.stockFreshHours, stockBuffer: s.stockBuffer, priceReviewBps: s.priceReviewBps, discoverIntervalHours: s.discoverIntervalHours, stockIntervalHours: s.stockIntervalHours, orderSyncIntervalHours: s.orderSyncIntervalHours, mirrorImages: s.mirrorImages }, "Settings saved.")}>{act.busy ? "Saving…" : "Save settings"}</Btn>
          <Note note={act.note} />
        </div>
      </fieldset>
    </>
  );
}
