import { useState } from "react";
import { CATALOGUE_GROUPS } from "@lazaada/shared";
import { Table, inputCls } from "../cells";
import { Btn, Note, useAction } from "./common";

export interface ScopedRule { scope: "category" | "brand" | "product"; key: string; rule: { markupBps?: number; minMarginBps?: number } }

const CATEGORY_SLUGS = CATALOGUE_GROUPS.flatMap((g) => g.categorySlugs);
const pct = (bps: number | undefined) => (bps === undefined ? "default" : `${bps / 100}%`);

/** Markup and minimum margin for one category, brand or product, on top of the default and supplier rules. */
export function ScopedRules({ rules, mayManage }: { rules: ScopedRule[]; mayManage: boolean }) {
  const act = useAction();
  const [f, setF] = useState({ scope: "category" as ScopedRule["scope"], key: "", markup: "", margin: "" });
  const bps = (v: string) => Math.round(Number(v) * 100);
  const valid = (v: string, max: number) => v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max);
  const ready = f.key.trim() !== "" && (f.markup !== "" || f.margin !== "") && valid(f.markup, 1000) && valid(f.margin, 90);
  const save = (next: ScopedRule[], done: string) => act.run("PUT", "/settings", { scopedRules: next }, done);
  const add = () => {
    const entry: ScopedRule = { scope: f.scope, key: f.key.trim(), rule: { ...(f.markup ? { markupBps: bps(f.markup) } : {}), ...(f.margin ? { minMarginBps: bps(f.margin) } : {}) } };
    void save([...rules.filter((r) => !(r.scope === entry.scope && r.key.toLowerCase() === entry.key.toLowerCase())), entry], "Rule saved. It applies to the next price calculation.").then((ok) => { if (ok) setF({ ...f, key: "", markup: "", margin: "" }); });
  };
  return (
    <div className="space-y-3">
      <p className="t-meta text-ink-600">A product rule beats a brand rule, which beats a category rule, which beats the supplier and default rules. For a product, enter the last part of its web address.</p>
      {rules.length > 0 ? (
        <Table caption="Rules for categories, brands and products" head={["For", "Name", "Markup", "Least margin", ""]}>
          {rules.map((r) => (
            <tr key={`${r.scope}:${r.key}`}>
              <td className="px-2">{r.scope}</td><td className="px-2 font-semibold">{r.key}</td><td className="px-2">{pct(r.rule.markupBps)}</td><td className="px-2">{pct(r.rule.minMarginBps)}</td>
              <td className="px-2">{mayManage ? <Btn kind="ghost" disabled={act.busy} onClick={() => void save(rules.filter((x) => x !== r), "Rule removed.")}>Remove</Btn> : null}</td>
            </tr>
          ))}
        </Table>
      ) : null}
      {mayManage ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-0.5"><label htmlFor="sr-scope" className="t-meta block font-semibold">Rule for</label><select id="sr-scope" value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value as ScopedRule["scope"], key: "" })} className={inputCls}><option value="category">category</option><option value="brand">brand</option><option value="product">product</option></select></div>
          <div className="space-y-0.5"><label htmlFor="sr-key" className="t-meta block font-semibold">Name</label>
            {f.scope === "category" ? <select id="sr-key" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} className={inputCls}><option value="">Choose…</option>{CATEGORY_SLUGS.map((c) => <option key={c}>{c}</option>)}</select>
              : <input id="sr-key" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} className={`${inputCls} w-56`} />}</div>
          <div className="space-y-0.5"><label htmlFor="sr-markup" className="t-meta block font-semibold">Markup %</label><input id="sr-markup" inputMode="decimal" value={f.markup} onChange={(e) => setF({ ...f, markup: e.target.value })} className={`${inputCls} w-20`} /></div>
          <div className="space-y-0.5"><label htmlFor="sr-margin" className="t-meta block font-semibold">Least margin %</label><input id="sr-margin" inputMode="decimal" value={f.margin} onChange={(e) => setF({ ...f, margin: e.target.value })} className={`${inputCls} w-20`} /></div>
          <Btn disabled={!ready || act.busy} onClick={add}>Add rule</Btn>
        </div>
      ) : null}
      <Note note={act.note} />
    </div>
  );
}
