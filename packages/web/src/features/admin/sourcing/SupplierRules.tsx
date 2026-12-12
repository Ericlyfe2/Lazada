import { useState } from "react";
import { inputCls } from "../cells";
import { Btn, Note, bps, money, useAction, useSourcing } from "./common";

type Kind = "pct" | "dollar" | "hours";
interface Field { key: string; text: string; kind: Kind; hint?: string }

/** Every pricing rule a supplier may override. A blank box means "use the global value". */
const RULE_FIELDS: Field[] = [
  { key: "markupBps", text: "Markup on landed cost (%)", kind: "pct" },
  { key: "minMarginBps", text: "Lowest margin on the price (%)", kind: "pct" },
  { key: "fixedMarkupMinor", text: "Fixed markup (USD)", kind: "dollar" },
  { key: "minProfitMinor", text: "Lowest profit per unit (USD)", kind: "dollar" },
  { key: "defaultShippingMinor", text: "Shipping per unit when unquoted (USD)", kind: "dollar" },
  { key: "customsBps", text: "Customs estimate (% of cost + shipping)", kind: "pct" },
  { key: "otherFeeBps", text: "Payment and handling (%)", kind: "pct" },
  { key: "fixedFeeMinor", text: "Fixed fee per unit (USD)", kind: "dollar" },
  { key: "roundToMinor", text: "Round the price up to a multiple of (USD)", kind: "dollar" },
  { key: "minRetailMinor", text: "Lowest shop price (USD)", kind: "dollar" },
  { key: "maxRetailMinor", text: "Highest shop price (USD)", kind: "dollar" },
  { key: "maxFxAgeHours", text: "Refuse exchange rates older than (hours)", kind: "hours" },
];
const INTERVALS: Field[] = [
  { key: "discoverIntervalHours", text: "Catalogue sync every (hours)", kind: "hours" },
  { key: "stockIntervalHours", text: "Stock sync every (hours)", kind: "hours" },
  { key: "orderSyncIntervalHours", text: "Order status check every (hours)", kind: "hours" },
];

type Rule = Record<string, number | null | undefined>;
interface Global { rule: Rule; discoverIntervalHours: number; stockIntervalHours: number; orderSyncIntervalHours: number }

/** "30.5" -> 3050 with no floating point; null when it is not a plain amount with at most two decimals. */
export function toMinor(text: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}
const fromMinor = (n: number): string => (n % 100 === 0 ? String(n / 100) : (n / 100).toFixed(2));
const show = (f: Field, n: number | null | undefined): string => (n === null || n === undefined ? "" : f.kind === "hours" ? String(n) : fromMinor(n));
const globalText = (f: Field, n: number | null | undefined): string => (n === null || n === undefined ? "none" : f.kind === "pct" ? bps(n) : f.kind === "dollar" ? money(String(n)) : `${n} h`);

export function SupplierRules({ supplierId, settings, mayManage }: { supplierId: string; settings: { rule?: Rule } & Record<string, unknown>; mayManage: boolean }) {
  const global = useSourcing<Global>("/settings");
  const act = useAction();
  const own = settings.rule ?? {};
  const [vals, setVals] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(RULE_FIELDS.map((f) => [f.key, show(f, own[f.key])])),
    ...Object.fromEntries(INTERVALS.map((f) => [f.key, show(f, settings[f.key] as number | undefined)])),
  }));
  const bad = [...RULE_FIELDS, ...INTERVALS].filter((f) => vals[f.key]!.trim() !== "" && (f.kind === "hours" ? !/^\d{1,4}$/.test(vals[f.key]!.trim()) || Number(vals[f.key]) < 1 : toMinor(vals[f.key]!) === null));

  function body(clear: boolean) {
    const rule: Record<string, number> = {};
    const intervals: Record<string, number | null> = {};
    for (const f of RULE_FIELDS) { const t = vals[f.key]!.trim(); if (!clear && t) rule[f.key] = f.kind === "hours" ? Number(t) : toMinor(t)!; }
    for (const f of INTERVALS) { const t = vals[f.key]!.trim(); intervals[f.key] = !clear && t ? Number(t) : null; }
    return { settings: { rule, ...intervals } };
  }
  const g = global.data;
  const input = (f: Field) => (
    <div key={f.key} className="space-y-0.5">
      <label htmlFor={`r-${supplierId}-${f.key}`} className="t-meta block font-semibold">{f.text}</label>
      <input id={`r-${supplierId}-${f.key}`} inputMode="decimal" value={vals[f.key]} disabled={!mayManage} placeholder={g ? `Global: ${globalText(f, (g.rule[f.key] ?? (g as unknown as Rule)[f.key]) as number | null | undefined)}` : ""}
        onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} aria-invalid={bad.includes(f) || undefined} className={`${inputCls} w-full tabular-nums`} />
    </div>
  );
  return (
    <details className="rounded-card border border-hairline p-3">
      <summary className="t-body cursor-pointer font-semibold">Pricing and sync for this supplier</summary>
      <div className="mt-3 space-y-3">
        <p className="t-meta text-ink-600">Anything left blank uses the global value from Pricing and rates and Sourcing settings. A value here applies to this supplier only, from the next price calculation. Prices already on sale are not changed until their next sync, and big changes wait for your approval.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{RULE_FIELDS.map(input)}</div>
        <div className="grid gap-3 sm:grid-cols-3">{INTERVALS.map(input)}</div>
        {bad.length ? <p role="alert" className="t-meta text-mall">Check {bad.map((f) => f.text.replace(/ \(.*\)/, "")).join(", ")}: use plain numbers (dollars and percentages with at most two decimals, hours as whole numbers of 1 or more).</p> : null}
        {mayManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Btn disabled={bad.length > 0 || act.busy} onClick={() => void act.run("PATCH", `/suppliers/${supplierId}`, body(false), "Saved for this supplier.")}>Save for this supplier</Btn>
            <Btn kind="ghost" disabled={act.busy} onClick={() => void act.run("PATCH", `/suppliers/${supplierId}`, body(true), "Back to the global values.").then((ok) => { if (ok) setVals(Object.fromEntries([...RULE_FIELDS, ...INTERVALS].map((f) => [f.key, ""]))); })}>Use the global values</Btn>
            <Note note={act.note} />
          </div>
        ) : null}
      </div>
    </details>
  );
}
