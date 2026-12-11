import { Link } from "react-router";
import { ErrorCard } from "../../../components/ui/States";
import { useCan } from "../hooks";
import { apiBlob } from "../../../lib/api";
import { Badge, Bars, Btn, Card, Loading, Meter, Note, StatusBadge, label, rateText, useAction, useSourcing, when } from "./common";

interface Overview {
  progress: { target: number; verified: number; shortfall: number; groups: { key: string; label: string; target: number; verified: number }[] };
  suppliers: { total: number; connected: number; awaiting: number; errored: number; paused: number; verified: number };
  products: { total: number; byStatus: Record<string, number> };
  attention: { duplicates: number; unmappedCategories: number; priceReview: number; needsReview: number; failedImports: number; deadLetterJobs: number };
  jobs: { queued: number; running: number; succeeded24h: number; failed24h: number };
  orders: Record<string, number>;
  discoveredPerDay: { day: string; count: number }[];
  fx: { currency: string; ghsPerUnit: string | null; at: string | null; source: string | null; stale: boolean | null }[];
  importsPaused: boolean; credentialsEnabled: boolean;
  recentProblems: { id: string; level: string; kind: string; message: string; createdAt: string }[];
}

const Tile = ({ n, text, tone, to, i }: { n: number | string; text: string; tone?: "green" | "gold"; to?: string; i: number }) => {
  const inner = <><span className="admin-stat-n">{n}</span><span className="admin-stat-l">{text}</span></>;
  const cls = "admin-stat admin-lift";
  return <li className={cls} data-tone={tone} style={{ "--i": i } as React.CSSProperties}>{to ? <Link to={to} className="flex flex-col gap-0.5">{inner}</Link> : inner}</li>;
};

export function SourcingOverview() {
  const q = useSourcing<Overview>("/overview");
  const mayManage = useCan("sourcing:manage");
  const pause = useAction();
  // fetched with the admin's sign-in, then handed to the browser as a download
  const exportCsv = async () => {
    const url = URL.createObjectURL(await apiBlob("/admin/sourcing/catalogue.csv"));
    const a = document.createElement("a");
    a.href = url;
    a.download = `lazaada-sourced-catalogue-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;
  const o = q.data;
  if (!o) return <Loading />;
  const published = o.products.byStatus["PUBLISHED"] ?? 0;
  const attention = o.attention.duplicates + o.attention.priceReview + o.attention.needsReview + o.attention.failedImports + o.attention.deadLetterJobs;
  const days = o.discoveredPerDay.map((d) => ({ key: d.day, value: d.count }));
  const orderTotal = Object.values(o.orders).reduce((a, b) => a + b, 0);
  return (
    <>
      {o.importsPaused ? (
        <div role="alert" className="rounded-card border border-mall bg-[#fde8ec] p-3">
          <p className="t-body font-semibold text-mall">All importing and syncing is paused.</p>
          <p className="t-meta text-ink-600">No discovery, import or stock sync runs for any supplier. Products already for sale stay for sale.</p>
          {mayManage ? <div className="mt-2"><Btn onClick={() => void pause.run("PUT", "/settings", { importsPaused: false }, "Importing resumed.")} disabled={pause.busy}>Resume importing</Btn></div> : null}
        </div>
      ) : null}
      {!o.credentialsEnabled ? <p className="t-meta text-ink-600">Supplier credentials cannot be saved yet: the server has no SUPPLIER_CREDENTIAL_KEY. Feeds and manual suppliers still work.</p> : null}

      <ul className="admin-stats">
        <Tile i={0} n={`${o.suppliers.connected}/${o.suppliers.total}`} text="Suppliers connected" to="/admin/sourcing/suppliers" />
        <Tile i={1} n={o.products.total} text="Products discovered" to="/admin/sourcing/catalogue" />
        <Tile i={2} n={published} text="Products for sale" tone="green" to="/admin/sourcing/catalogue?status=PUBLISHED" />
        <Tile i={3} n={attention} text="Waiting on you" tone="gold" to="/admin/sourcing/review" />
      </ul>

      <Card title="Catalogue target" aside={<button type="button" className="t-meta text-pink" onClick={() => void exportCsv()}>Export CSV</button>}>
        <p className="t-body" data-testid="catalogue-progress"><span className="font-semibold tabular-nums">{o.progress.verified.toLocaleString()} / {o.progress.target.toLocaleString()}</span> verified supplier products on sale · {o.progress.shortfall.toLocaleString()} short</p>
        <progress className="mt-2 h-2 w-full" max={o.progress.target} value={o.progress.verified} aria-label="Progress towards the catalogue target" />
        <ul className="t-meta mt-2 grid gap-1 sm:grid-cols-2">
          {o.progress.groups.map((g) => <li key={g.key} className="flex justify-between gap-2"><span>{g.label}</span><span className="tabular-nums">{g.verified} / {g.target}</span></li>)}
        </ul>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="New products found, last 14 days">
          {days.length ? <Bars data={days} label="New supplier products per day" /> : <p className="t-body text-ink-600">Nothing discovered yet. Connect a supplier, then run a catalogue sync.</p>}
        </Card>
        <Card title="Products by stage">
          {o.products.total === 0 ? <p className="t-body text-ink-600">No products yet.</p> : <Meter rows={Object.entries(o.products.byStatus).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: label(k), value: v }))} />}
        </Card>
        <Card title="Needs a decision">
          <ul className="t-body space-y-1.5">
            {([
              ["Possible duplicates", o.attention.duplicates, "/admin/sourcing/review?tab=duplicates"],
              ["Categories not mapped", o.attention.unmappedCategories, "/admin/sourcing/review?tab=mapping"],
              ["Supplier price moved, held", o.attention.priceReview, "/admin/sourcing/catalogue?status=PRICE_REVIEW"],
              ["Held for review", o.attention.needsReview, "/admin/sourcing/catalogue?status=NEEDS_REVIEW"],
              ["Listings that failed checks", o.attention.failedImports, "/admin/sourcing/catalogue?status=IMPORT_FAILED"],
              ["Jobs out of retries", o.attention.deadLetterJobs, "/admin/sourcing/jobs?status=FAILED"],
            ] as [string, number, string][]).map(([text, n, to]) => (
              <li key={text} className="flex items-center justify-between gap-2"><Link to={to} className="text-ink-900 underline decoration-hairline hover:text-pink">{text}</Link><Badge tone={n > 0 ? "gold" : "green"}>{n}</Badge></li>
            ))}
          </ul>
        </Card>
        <Card title="Exchange rates used for pricing" aside={<Link to="/admin/sourcing/pricing" className="t-meta text-pink">Manage</Link>}>
          <ul className="t-body space-y-1.5">
            {o.fx.map((f) => (
              <li key={f.currency} className="flex flex-wrap items-center justify-between gap-2">
                <span><span className="font-semibold">{f.currency}</span> <span className="tabular-nums">{f.ghsPerUnit ? `GH₵${rateText(f.ghsPerUnit)}` : "no rate"}</span></span>
                {f.ghsPerUnit ? <Badge tone={f.stale ? "red" : "green"} title={f.source ?? ""}>{f.stale ? "Stale: pricing blocked" : `Updated ${when(f.at)}`}</Badge> : <Badge tone="gold">Add a rate to price {f.currency} products</Badge>}
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Background jobs">
          <p className="t-body">{o.jobs.running} running · {o.jobs.queued} queued · {o.jobs.succeeded24h} finished and {o.jobs.failed24h} failed in the last 24 hours.</p>
          <Link to="/admin/sourcing/jobs" className="t-meta text-pink">Open the job monitor</Link>
        </Card>
        <Card title="Supplier orders">
          {orderTotal === 0 ? <p className="t-body text-ink-600">No supplier orders yet. They appear once a paid order contains a sourced product.</p> : <Meter rows={Object.entries(o.orders).map(([k, v]) => ({ label: label(k), value: v }))} />}
          <Link to="/admin/sourcing/orders" className="t-meta text-pink">Open supplier orders</Link>
        </Card>
      </div>

      <Card title="Recent problems" aside={<Link to="/admin/sourcing/jobs?tab=log" className="t-meta text-pink">Full integration log</Link>}>
        {o.recentProblems.length === 0 ? <p className="t-body text-ink-600">No warnings or errors logged.</p> : (
          <ul className="t-body divide-y divide-hairline">
            {o.recentProblems.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-2 py-1.5"><StatusBadge status={e.level} /><span className="min-w-0 flex-1 break-words">{e.message}</span><span className="t-meta text-ink-600">{when(e.createdAt)}</span></li>
            ))}
          </ul>
        )}
      </Card>
      <Note note={pause.note} />
    </>
  );
}
