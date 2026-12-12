import { useState, type FormEvent } from "react";
import { ErrorCard } from "../../../components/ui/States";
import { Table, inputCls } from "../cells";
import { useCan } from "../hooks";
import { SupplierFeedFile, type FeedUploadInfo } from "./SupplierFeedFile";
import { SupplierRules } from "./SupplierRules";
import { Badge, Btn, Card, Loading, Note, StatusBadge, bps, label, useAction, useSourcing, when } from "./common";

interface Supplier {
  id: string; name: string; businessName: string | null; kind: "DOMESTIC" | "GHANAIAN" | "INTERNATIONAL"; country: string; city: string | null; email: string | null; phone: string | null; website: string | null;
  integration: string; integrationLabel: string; integrationStatus: string; integrationNote: string; credentialFields: string[]; capabilities: Record<string, boolean>; endpointUrl: string | null;
  connection: string; verification: string; paused: boolean; autoPublish: boolean; autoFulfil: boolean; hasCredentials: boolean; credentialsHint: string | null; settings: { currency?: string; autoSync?: boolean; rule?: Record<string, number | null | undefined> } & Record<string, unknown>; feedUpload: FeedUploadInfo | null;
  lastHealthAt: string | null; lastHealthOk: boolean | null; lastHealthDetail: string | null; lastDiscoveredAt: string | null; products: number; agreementStatus: string | null; notes: string | null;
}
interface Integration { integration: string; label: string; status: string; note: string }
interface Perf { supplierId: string; supplier: string; products: number; published: number; failedImports: number; jobsLast30: number; jobsFailedLast30: number; stockFresh: number; stockTotal: number; orders: number; delivered: number; problem: number; avgDispatchHours: number | null; reliabilityPct: number | null }

const CAPS: [string, string][] = [["listProducts", "Catalogue"], ["stock", "Stock"], ["shippingQuote", "Shipping quotes"], ["placeOrder", "Order placement"], ["tracking", "Tracking"]];

function Register({ integrations, onDone }: { integrations: Integration[]; onDone: (message: string) => void }) {
  const act = useAction();
  const [f, setF] = useState({ name: "", businessName: "", kind: "DOMESTIC", country: "US", city: "", contactName: "", email: "", phone: "", website: "", integration: "CSV_FEED", endpointUrl: "", currency: "USD", agreementStatus: "", notes: "" });
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  const picked = integrations.find((i) => i.integration === f.integration);
  const feed = f.integration === "CSV_FEED" || f.integration === "JSON_FEED" || f.integration === "XML_FEED" || f.integration === "WOOCOMMERCE" || f.integration === "SHOPIFY";
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = { name: f.name, kind: f.kind, country: f.country, integration: f.integration, currencies: [f.currency] };
    for (const k of ["businessName", "city", "contactName", "email", "phone", "website", "agreementStatus", "notes"] as const) if (f[k].trim()) body[k] = f[k].trim();
    if (feed && f.endpointUrl.trim()) body["endpointUrl"] = f.endpointUrl.trim();
    const message = `${f.name} registered. It is unverified, so nothing it sends goes on sale automatically.`;
    if (await act.run("POST", "/suppliers", body, message)) onDone(message);
  }
  const L = ({ id, text, children }: { id: string; text: string; children: React.ReactNode }) => <div className="space-y-0.5"><label htmlFor={id} className="t-meta block font-semibold">{text}</label>{children}</div>;
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-3 sm:grid-cols-2">
      <L id="s-name" text="Supplier name"><input id="s-name" required minLength={2} value={f.name} onChange={(e) => set("name", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-biz" text="Registered business name"><input id="s-biz" value={f.businessName} onChange={(e) => set("businessName", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-kind" text="Where is the supplier?">
        <select id="s-kind" value={f.kind} onChange={(e) => set("kind", e.target.value)} className={`${inputCls} w-full`}><option value="DOMESTIC">US supplier</option><option value="INTERNATIONAL">Outside the US</option></select>
      </L>
      <L id="s-country" text="Country"><input id="s-country" required value={f.country} onChange={(e) => set("country", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-city" text="City"><input id="s-city" value={f.city} onChange={(e) => set("city", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-contact" text="Contact person"><input id="s-contact" value={f.contactName} onChange={(e) => set("contactName", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-email" text="Contact email"><input id="s-email" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-phone" text="Contact phone"><input id="s-phone" value={f.phone} onChange={(e) => set("phone", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-web" text="Website"><input id="s-web" type="url" value={f.website} onChange={(e) => set("website", e.target.value)} className={`${inputCls} w-full`} /></L>
      <L id="s-cur" text="Prices are quoted in">
        <select id="s-cur" value={f.currency} onChange={(e) => set("currency", e.target.value)} className={`${inputCls} w-full`}>{["USD", "EUR", "GBP", "CNY", "GHS"].map((c) => <option key={c}>{c}</option>)}</select>
      </L>
      <L id="s-int" text="How do we get their products?">
        <select id="s-int" value={f.integration} onChange={(e) => set("integration", e.target.value)} className={`${inputCls} w-full`}>{integrations.map((i) => <option key={i.integration} value={i.integration}>{i.label}{i.status === "AWAITING_VERIFICATION" ? " (awaiting verification)" : ""}</option>)}</select>
      </L>
      {feed ? <L id="s-url" text={f.integration === "WOOCOMMERCE" ? "Store address (https)" : f.integration === "SHOPIFY" ? "Store address (https://your-store.myshopify.com)" : "Feed address (https), or upload a file after registering"}><input id="s-url" type="url" value={f.endpointUrl} placeholder="https://" onChange={(e) => set("endpointUrl", e.target.value)} className={`${inputCls} w-full`} /></L> : null}
      <L id="s-agree" text="Agreement status"><input id="s-agree" value={f.agreementStatus} placeholder="e.g. Signed 2026-12-01" onChange={(e) => set("agreementStatus", e.target.value)} className={`${inputCls} w-full`} /></L>
      <div className="sm:col-span-2"><L id="s-notes" text="Notes"><textarea id="s-notes" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} className={`${inputCls} w-full`} /></L></div>
      {picked ? <p className="t-meta text-ink-600 sm:col-span-2">{picked.note}</p> : null}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2"><Btn type="submit" disabled={act.busy}>{act.busy ? "Registering…" : "Register supplier"}</Btn><Note note={act.note} /></div>
    </form>
  );
}

function Detail({ s, mayManage }: { s: Supplier; mayManage: boolean }) {
  const act = useAction();
  const [cred, setCred] = useState<Record<string, string>>({});
  const [cur, setCur] = useState(s.settings.currency ?? "");
  const savedUnits = typeof s.settings["inStockUnits"] === "number" ? String(s.settings["inStockUnits"]) : "";
  const [units, setUnits] = useState(savedUnits);
  const post = (path: string, done: string, body: unknown = undefined) => void act.run("POST", `/suppliers/${s.id}${path}`, body, done);
  const caps = CAPS.filter(([k]) => s.capabilities[k]).map(([, t]) => t);
  const credsFilled = Object.values(cred).some((v) => v.trim());
  return (
    <div className="space-y-3 border-t border-hairline pt-3">
      <p className="t-meta text-ink-600">{s.integrationNote}</p>
      <p className="t-meta"><span className="font-semibold">Can do through its API:</span> {caps.length ? caps.join(", ") : "nothing automatic: products and orders are handled by hand or by upload"}.</p>
      <p className="t-meta text-ink-600">
        Last check: {s.lastHealthAt ? `${when(s.lastHealthAt)} — ${s.lastHealthOk ? "reachable" : "failed"}${s.lastHealthDetail ? `: ${s.lastHealthDetail}` : ""}` : "never"} · Last catalogue sync: {when(s.lastDiscoveredAt)}
      </p>
      {s.credentialFields.length ? (
        <div className="space-y-2">
          <h3 className="t-body font-semibold">Credentials</h3>
          <p className="t-meta text-ink-600">{s.hasCredentials ? `Saved and encrypted (${s.credentialsHint}). Saved values are never shown again; type a new one to replace it.` : "Not saved yet."}</p>
          {mayManage ? (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act.run("PUT", `/suppliers/${s.id}/credentials`, { fields: Object.fromEntries(Object.entries(cred).filter(([, v]) => v.trim())) }, "Credentials saved. Run a connection test next.").then((ok) => { if (ok) setCred({}); }); }}>
              {s.credentialFields.map((k) => (
                <div key={k} className="space-y-0.5"><label htmlFor={`c-${s.id}-${k}`} className="t-meta block font-semibold">{label(k.replace(/([A-Z])/g, " $1"))}</label>
                  <input id={`c-${s.id}-${k}`} type="password" autoComplete="off" value={cred[k] ?? ""} onChange={(e) => setCred({ ...cred, [k]: e.target.value })} className={`${inputCls} w-56`} /></div>
              ))}
              <Btn type="submit" disabled={!credsFilled || act.busy}>Save credentials</Btn>
              {s.hasCredentials ? <Btn kind="danger" disabled={act.busy} onClick={() => void act.run("DELETE", `/suppliers/${s.id}/credentials`, undefined, "Credentials removed.")}>Remove</Btn> : null}
            </form>
          ) : null}
        </div>
      ) : null}
      {["CSV_FEED", "JSON_FEED", "XML_FEED"].includes(s.integration) ? <SupplierFeedFile supplierId={s.id} current={s.feedUpload} hasUrl={!!s.endpointUrl} mayManage={mayManage} /> : null}
      {s.integration === "DAWUROBO" && mayManage ? (
        <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); void act.run("PATCH", `/suppliers/${s.id}`, { settings: { inStockUnits: units ? Number(units) : null } }, "Saved. Sync the catalogue to apply it."); }}>
          <label htmlFor={`units-${s.id}`} className="t-meta block font-semibold">Units to offer when Dawurobo says an item is in stock</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id={`units-${s.id}`} type="number" min={1} max={1000} step={1} value={units} onChange={(e) => setUnits(e.target.value)} className={`${inputCls} w-28`} />
            <Btn kind="ghost" type="submit" disabled={units === savedUnits || act.busy}>Save units</Btn>
          </div>
          <p className="t-meta text-ink-600">Dawurobo does not give a count. Left blank, its products show as sold out. The safety buffer in Sourcing Settings is taken off this number.</p>
        </form>
      ) : null}
      <SupplierRules key={s.id} supplierId={s.id} settings={s.settings} mayManage={mayManage} />
      {mayManage ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-0.5"><label htmlFor={`cur-${s.id}`} className="t-meta block font-semibold">Prices quoted in</label>
              <select id={`cur-${s.id}`} value={cur} onChange={(e) => setCur(e.target.value)} className={inputCls}><option value="">Not set</option>{["GHS", "USD", "EUR", "GBP", "CNY"].map((c) => <option key={c}>{c}</option>)}</select></div>
            <Btn kind="ghost" disabled={!cur || cur === (s.settings.currency ?? "") || act.busy} onClick={() => void act.run("PATCH", `/suppliers/${s.id}`, { settings: { currency: cur } }, "Currency saved.")}>Save currency</Btn>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="t-body flex items-center gap-2"><input type="checkbox" className="admin-switch" checked={!!s.settings.autoSync} onChange={(e) => void act.run("PATCH", `/suppliers/${s.id}`, { settings: { autoSync: e.target.checked } }, e.target.checked ? "Scheduled syncs on." : "Scheduled syncs off.")} />Sync on a schedule</label>
            <label className="t-body flex items-center gap-2" title={s.verification === "VERIFIED" ? "" : "Verify the supplier first"}><input type="checkbox" className="admin-switch" checked={s.autoPublish} disabled={s.verification !== "VERIFIED"} onChange={(e) => void act.run("PATCH", `/suppliers/${s.id}`, { autoPublish: e.target.checked }, e.target.checked ? "New products will go on sale automatically." : "New products will be saved as drafts.")} />Publish new products automatically</label>
            <label className="t-body flex items-center gap-2" title={s.capabilities["placeOrder"] ? "" : "No verified order API for this supplier"}><input type="checkbox" className="admin-switch" checked={s.autoFulfil} disabled={s.verification !== "VERIFIED" || !s.capabilities["placeOrder"]} onChange={(e) => void act.run("PATCH", `/suppliers/${s.id}`, { autoFulfil: e.target.checked }, e.target.checked ? "Orders will be placed with this supplier through its API." : "Orders will be placed by hand.")} />Place orders through its API</label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Btn kind="ghost" disabled={act.busy} onClick={() => post("/test", "Connection checked.")}>Test connection</Btn>
            {s.capabilities["listProducts"] ? <Btn kind="ghost" disabled={act.busy} onClick={() => post("/jobs", "Catalogue sync queued. Open Jobs and logs to watch it.", { kind: "DISCOVER", full: true })}>Sync catalogue</Btn> : null}
            {s.capabilities["stock"] ? <Btn kind="ghost" disabled={act.busy} onClick={() => post("/jobs", "Stock sync queued.", { kind: "STOCK_SYNC" })}>Sync stock</Btn> : null}
            {s.paused ? <Btn kind="ghost" disabled={act.busy} onClick={() => post("/resume", "Supplier resumed.")}>Resume</Btn> : <Btn kind="danger" disabled={act.busy} onClick={() => post("/pause", "Supplier paused: its products show as sold out.")}>Pause supplier</Btn>}
            {s.verification !== "VERIFIED" ? <Btn disabled={act.busy} onClick={() => post("/verification", "Supplier verified.", { state: "VERIFIED" })}>Mark verified</Btn> : <Btn kind="ghost" disabled={act.busy} onClick={() => post("/verification", "Supplier set to unverified.", { state: "UNVERIFIED" })}>Remove verification</Btn>}
            {s.verification !== "SUSPENDED" ? <Btn kind="danger" disabled={act.busy} onClick={() => post("/verification", "Supplier suspended: its products are off sale.", { state: "SUSPENDED" })}>Suspend</Btn> : null}
            {s.connection !== "DISCONNECTED" ? <Btn kind="danger" disabled={act.busy} onClick={() => post("/disconnect", "Supplier disconnected and its queued jobs cancelled.")}>Disconnect</Btn> : null}
          </div>
        </>
      ) : null}
      <Note note={act.note} />
    </div>
  );
}

export function SourcingSuppliers() {
  const list = useSourcing<{ items: Supplier[] }>("/suppliers");
  const ints = useSourcing<{ items: Integration[] }>("/integrations");
  const perf = useSourcing<{ items: Perf[] }>("/performance");
  const mayManage = useCan("sourcing:manage");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  if (list.isError) return <ErrorCard onRetry={() => void list.refetch()} />;
  if (!list.data || !ints.data) return <Loading />;
  return (
    <>
      <Card title="Supplier connections" aside={mayManage ? <Btn onClick={() => setAdding(!adding)}>{adding ? "Close" : "Register a supplier"}</Btn> : null}>
        {adding ? <div className="mb-4 border-b border-hairline pb-4"><Register integrations={ints.data.items} onDone={(m) => { setAdding(false); setFlash(m); }} /></div> : null}
        {flash ? <p role="status" className="t-meta mb-2 text-accent-green">{flash}</p> : null}
        {list.data.items.length === 0 ? <p className="t-body text-ink-600">No suppliers yet. Register one to start sourcing. A new supplier is always unverified: nothing it sends goes on sale until you verify it and publish.</p> : (
          <ul className="space-y-3">
            {list.data.items.map((s) => (
              <li key={s.id} className="rounded-card border border-hairline p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="t-body min-w-0 flex-1 truncate font-semibold">{s.name}</h3>
                  <Badge tone="grey">{s.kind === "INTERNATIONAL" ? "International" : s.kind === "GHANAIAN" ? "Ghana" : "US"}</Badge>
                  <Badge tone="pink">{s.integrationLabel}</Badge>
                  <StatusBadge status={s.connection} />
                  <StatusBadge status={s.verification} />
                  {s.paused ? <Badge tone="red">Paused</Badge> : null}
                  {s.integrationStatus === "AWAITING_VERIFICATION" ? <Badge tone="gold">Awaiting verification</Badge> : null}
                </div>
                <p className="t-meta mt-1 text-ink-600">{s.products} products · {s.country}{s.city ? `, ${s.city}` : ""}{s.settings.currency ? ` · quoted in ${s.settings.currency}` : ""}{s.settings.autoSync ? " · scheduled" : ""}</p>
                <button type="button" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)} className="t-meta mt-1 text-pink">{open === s.id ? "Hide details" : "Details and controls"}</button>
                {open === s.id ? <div className="mt-2"><Detail s={s} mayManage={mayManage} /></div> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Supplier performance (last 30 days)">
        <p className="t-meta mb-2 text-ink-600">Reliability is the share of finished supplier orders that were delivered. It shows a dash until a supplier has at least 5 finished orders, because a score from fewer would be a guess.</p>
        {perf.data ? (
          <Table caption="Supplier performance" head={["Supplier", "Products", "On sale", "Failed listings", "Jobs failed", "Stock fresh", "Orders", "Dispatch", "Reliability"]}>
            {perf.data.items.map((p) => (
              <tr key={p.supplierId}>
                <td className="px-2 font-semibold">{p.supplier}</td><td className="px-2 tabular-nums">{p.products}</td><td className="px-2 tabular-nums">{p.published}</td><td className="px-2 tabular-nums">{p.failedImports}</td>
                <td className="px-2 tabular-nums">{p.jobsFailedLast30}/{p.jobsLast30}</td><td className="px-2 tabular-nums">{p.stockTotal ? `${p.stockFresh}/${p.stockTotal}` : "—"}</td>
                <td className="px-2 tabular-nums">{p.orders ? `${p.delivered} delivered, ${p.problem} problem` : "—"}</td><td className="px-2 tabular-nums">{p.avgDispatchHours === null ? "—" : `${p.avgDispatchHours} h`}</td>
                <td className="px-2 tabular-nums">{p.reliabilityPct === null ? "—" : bps(p.reliabilityPct * 100)}</td>
              </tr>
            ))}
          </Table>
        ) : <Loading />}
      </Card>
    </>
  );
}
