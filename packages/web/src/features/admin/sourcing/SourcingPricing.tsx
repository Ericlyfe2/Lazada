import { useEffect, useState } from "react";
import { ScopedRules, type ScopedRule } from "./ScopedRules";
import { Table, inputCls } from "../cells";
import { useCan } from "../hooks";
import { Badge, Btn, Card, Loading, Note, money, rateText, useAction, useSourcing, when } from "./common";

interface Settings { rule: Rule; scopedRules: ScopedRule[] }
interface Rule { markupBps: number; fixedMarkupMinor: number; minProfitMinor: number; minMarginBps: number; defaultShippingMinor: number; customsBps: number; otherFeeBps: number; fixedFeeMinor: number; roundToMinor: number; minRetailMinor: number | null; maxRetailMinor: number | null; maxFxAgeHours: number }
interface Fx { items: { currency: string; usdPerUnit: string | null; at: string | null; source: string | null; stale: boolean | null }[]; maxAgeHours: number }
interface Preview { outcome: string; costBaseMinor: string; shippingMinor: string; shippingIsEstimate: boolean; customsMinor: string; feesMinor: string; landedMinor: string; retailMinor: string | null; profitMinor: string | null; marginBps: number | null; markupBps: number | null; fxSource: string | null }

/** A percentage typed as 30 or 12.5 becomes basis points (3000, 1250) without float drift. */
const pctToBps = (v: string): number => Math.round(Number(v) * 100);
const bpsToPct = (n: number): string => String(n / 100);
/** Cents typed as dollars. */
const dollarsToMinor = (v: string): number => Math.round(Number(v) * 100);
const minorToDollars = (n: number | null): string => (n === null ? "" : (n / 100).toFixed(2));

function RuleEditor({ rule, mayManage }: { rule: Rule; mayManage: boolean }) {
  const act = useAction();
  const [f, setF] = useState({ markup: bpsToPct(rule.markupBps), fixed: minorToDollars(rule.fixedMarkupMinor), minProfit: minorToDollars(rule.minProfitMinor), minMargin: bpsToPct(rule.minMarginBps), ship: minorToDollars(rule.defaultShippingMinor), customs: bpsToPct(rule.customsBps), fees: bpsToPct(rule.otherFeeBps), fixedFee: minorToDollars(rule.fixedFeeMinor), round: minorToDollars(rule.roundToMinor), minRetail: minorToDollars(rule.minRetailMinor), maxRetail: minorToDollars(rule.maxRetailMinor), fxAge: String(rule.maxFxAgeHours) });
  useEffect(() => { /* the form is seeded once; saved values come back through the query */ }, []);
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  const bad = Object.entries(f).some(([k, v]) => (k === "minRetail" || k === "maxRetail" ? v !== "" && !Number.isFinite(Number(v)) : v === "" || !Number.isFinite(Number(v)) || Number(v) < 0));
  const F = ({ k, text, hint, suffix }: { k: keyof typeof f; text: string; hint: string; suffix: string }) => (
    <div className="space-y-0.5"><label htmlFor={`r-${k}`} className="t-body block font-semibold">{text}</label>
      <div className="flex items-center gap-1"><input id={`r-${k}`} inputMode="decimal" value={f[k]} onChange={(e) => set(k, e.target.value)} className={`${inputCls} w-28 tabular-nums`} /><span className="t-meta text-ink-600">{suffix}</span></div><p className="t-meta text-ink-600">{hint}</p></div>
  );
  return (
    <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <F k="markup" text="Markup on landed cost" suffix="%" hint="Added on top of what the product costs us delivered. 30% on a $120 landed cost is $36." />
        <F k="fixed" text="Extra fixed amount" suffix="USD" hint="Added to every price on top of the markup." />
        <F k="minProfit" text="Least profit per item" suffix="USD" hint="The markup is raised to at least this." />
        <F k="minMargin" text="Least gross margin" suffix="%" hint="Profit as a share of the shop price. Markup and margin are different: 30% markup is a 23% margin." />
        <F k="ship" text="Shipping used when no quote exists" suffix="USD" hint="An estimate, labelled as one. Real quotes replace it." />
        <F k="customs" text="Import charges estimate" suffix="%" hint="Share of cost plus shipping set aside for customs." />
        <F k="fees" text="Handling and payment costs" suffix="%" hint="Share of the cost before fees." />
        <F k="fixedFee" text="Fixed cost per item" suffix="USD" hint="Packing or handling per item." />
        <F k="round" text="Round prices up to a multiple of" suffix="USD" hint="1 rounds up to a whole dollar. Rounding always goes up." />
        <F k="minRetail" text="Lowest shop price" suffix="USD" hint="Leave empty for none." />
        <F k="maxRetail" text="Highest shop price" suffix="USD" hint="Leave empty for none. A cap that breaks the margin is flagged, not applied silently." />
        <F k="fxAge" text="Exchange rate trusted for" suffix="hours" hint="An older rate blocks pricing until it is refreshed." />
      </div>
      {mayManage ? (
        <div className="flex flex-wrap items-center gap-3">
          <Btn disabled={bad || act.busy} onClick={() => void act.run("PUT", "/settings", { rule: { markupBps: pctToBps(f.markup), fixedMarkupMinor: dollarsToMinor(f.fixed), minProfitMinor: dollarsToMinor(f.minProfit), minMarginBps: pctToBps(f.minMargin), defaultShippingMinor: dollarsToMinor(f.ship), customsBps: pctToBps(f.customs), otherFeeBps: pctToBps(f.fees), fixedFeeMinor: dollarsToMinor(f.fixedFee), roundToMinor: dollarsToMinor(f.round), minRetailMinor: f.minRetail === "" ? null : dollarsToMinor(f.minRetail), maxRetailMinor: f.maxRetail === "" ? null : dollarsToMinor(f.maxRetail), maxFxAgeHours: Math.round(Number(f.fxAge)) } }, "Pricing rule saved. It applies to the next price calculation; existing order prices never change.")}>Save pricing rule</Btn>
          <Note note={act.note} />
        </div>
      ) : null}
    </fieldset>
  );
}

function Simulator() {
  const act = useAction();
  const [f, setF] = useState({ cost: "100", currency: "USD", shipping: "5" });
  const [out, setOut] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setErr(null);
    try {
      const { api } = await import("../../../lib/api");
      setOut(await api<Preview>("/admin/sourcing/pricing/preview", { method: "POST", body: { cost: f.cost, currency: f.currency, ...(f.shipping.trim() ? { shipping: f.shipping } : {}) } }));
    } catch (e) { setOut(null); setErr(e instanceof Error ? e.message : "Could not calculate"); }
  }
  void act;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-0.5"><label htmlFor="sim-cost" className="t-meta block font-semibold">Supplier cost</label><input id="sim-cost" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} className={`${inputCls} w-28 tabular-nums`} /></div>
        <div className="space-y-0.5"><label htmlFor="sim-cur" className="t-meta block font-semibold">Currency</label><select id="sim-cur" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} className={inputCls}>{["GHS", "USD", "EUR", "GBP", "CNY"].map((c) => <option key={c}>{c}</option>)}</select></div>
        <div className="space-y-0.5"><label htmlFor="sim-ship" className="t-meta block font-semibold">Shipping in USD (optional)</label><input id="sim-ship" inputMode="decimal" value={f.shipping} onChange={(e) => setF({ ...f, shipping: e.target.value })} className={`${inputCls} w-28 tabular-nums`} /></div>
        <Btn kind="ghost" onClick={() => void go()}>Calculate</Btn>
      </div>
      {err ? <p role="alert" className="t-meta text-mall">{err}</p> : null}
      {out ? (
        out.outcome === "OK" || out.outcome === "BELOW_MARGIN" ? (
          <ul className="t-body space-y-0.5" aria-live="polite">
            <li>Cost in US dollars: <b className="tabular-nums">{money(out.costBaseMinor)}</b></li>
            <li>Shipping: <b className="tabular-nums">{money(out.shippingMinor)}</b> {out.shippingIsEstimate ? <Badge tone="gold">estimate</Badge> : <Badge tone="green">quoted</Badge>}</li>
            <li>Import charges and fees: <b className="tabular-nums">{money(String(BigInt(out.customsMinor) + BigInt(out.feesMinor)))}</b></li>
            <li>Landed cost: <b className="tabular-nums">{money(out.landedMinor)}</b></li>
            <li>Shop price: <b className="tabular-nums text-pink">{money(out.retailMinor)}</b> · profit {money(out.profitMinor)} · margin {out.marginBps === null ? "—" : `${(out.marginBps / 100).toFixed(1)}%`} · markup {out.markupBps === null ? "—" : `${(out.markupBps / 100).toFixed(1)}%`}</li>
            {out.outcome === "BELOW_MARGIN" ? <li className="text-mall">This price misses the minimum margin or profit.</li> : null}
          </ul>
        ) : <p role="alert" className="t-body text-mall">{out.outcome === "NO_FX" ? "There is no exchange rate for this currency. Add one above." : out.outcome === "STALE_FX" ? "The exchange rate is too old. Update it above." : "That cost can't be priced."}</p>
      ) : null}
    </div>
  );
}

export function SourcingPricing() {
  const s = useSourcing<Settings>("/settings");
  const fx = useSourcing<Fx>("/fx");
  const mayManage = useCan("sourcing:manage");
  const act = useAction();
  const [rate, setRate] = useState<Record<string, string>>({});
  if (!s.data || !fx.data) return <Loading />;
  return (
    <>
      <Card title="Exchange rates (USD per one unit)">
        <p className="t-meta mb-2 text-ink-600">Every foreign price is converted with the newest rate here, and the rate used is saved with each price. USD and GBP also follow the storefront's own rates; whichever is newer wins. Rates older than {fx.data.maxAgeHours} hours block pricing, so a stale rate can't quietly misprice products.</p>
        <Table caption="Supplier currency exchange rates" head={["Currency", "USD per unit", "Source", "Updated", "New rate"]}>
          {fx.data.items.map((r) => (
            <tr key={r.currency}>
              <td className="px-2 font-semibold">{r.currency}</td><td className="px-2 tabular-nums">{r.usdPerUnit ? rateText(r.usdPerUnit) : "none"}</td><td className="t-meta px-2 text-ink-600">{r.source ?? "—"}</td>
              <td className="px-2">{r.at ? <>{when(r.at)} {r.stale ? <Badge tone="red">stale</Badge> : null}</> : "—"}</td>
              <td className="px-2">{mayManage ? <div className="flex flex-wrap items-center gap-1"><input aria-label={`New ${r.currency} rate`} inputMode="decimal" placeholder="e.g. 1.08" value={rate[r.currency] ?? ""} onChange={(e) => setRate({ ...rate, [r.currency]: e.target.value })} className={`${inputCls} w-24 tabular-nums`} />
                <Btn kind="ghost" disabled={!rate[r.currency] || act.busy} onClick={() => void act.run("PUT", "/fx", { currency: r.currency, rate: rate[r.currency], source: "Entered by an admin" }, `${r.currency} rate saved.`).then((ok) => { if (ok) setRate({ ...rate, [r.currency]: "" }); })}>Save</Btn></div> : null}</td>
            </tr>
          ))}
        </Table>
        <Note note={act.note} />
      </Card>
      <Card title="Pricing rule">
        <p className="t-meta mb-3 text-ink-600">The default rule for every supplier. A supplier can override it. Prices are calculated in whole cents, always round up, and are saved with every input so any price can be explained later.</p>
        <RuleEditor rule={s.data.rule} mayManage={mayManage} />
      </Card>
      <Card title="Rules for a category, brand or product"><ScopedRules rules={s.data.scopedRules} mayManage={mayManage} /></Card>
      <Card title="Try a price"><Simulator /></Card>
    </>
  );
}
