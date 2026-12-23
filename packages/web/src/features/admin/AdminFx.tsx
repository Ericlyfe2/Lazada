import { useState } from "react";
import type { AdminFxRate } from "@lazaada/shared";
import { ErrorCard } from "../../components/ui/States";
import { Table, TextCell, useShortList } from "./cells";
import { useAdminList, useAdminMutations, useCan } from "./hooks";

const QUOTES = ["GBP", "GHS"] as const;

export function AdminFx() {
  const mayManage = useCan("settings:manage");
  const list = useAdminList<AdminFxRate>("fx-rates");
  const { create } = useAdminMutations("fx-rates");
  const [note, setNote] = useState<string | null>(null);
  const latest = (q: string) => list.data?.items.find((r) => r.quote === q);
  const ledger = useShortList(list.data?.items ?? [], 10, "rates");
  return (
    <>
      {mayManage ? null : <p className="t-meta text-ink-600">Your role can view exchange rates but not change them.</p>}
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
      <div className="rounded-card bg-surface p-3">
        <h2 className="t-title">Current rates (per $1)</h2>
        <p className="t-meta mb-2 text-ink-600">The rate history is an append-only ledger. Editing a rate adds a new row, so old orders keep the rate they were placed at.</p>
        <ul className="space-y-1">
          {QUOTES.map((q) => (
            <li key={q} className="t-body flex items-center gap-3">
              <span className="w-12 font-semibold">{q}</span>
              <div className="w-32">
                <TextCell
                  mono
                  label={`${q} rate`}
                  value={latest(q)?.rate ?? ""}
                  onSave={(v) => create.mutateAsync({ quote: q, rate: v }).then(() => setNote(`Added a new ${q} rate.`))}
                />
              </div>
            </li>
          ))}
        </ul>
        {note ? <p role="status" className="t-meta mt-2 text-accent-green">{note}</p> : null}
      </div>
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <>
        <Table caption="FX rate ledger" head={["Currency", "Rate", "Source", "Fetched"]}>
          {ledger.shown.map((r) => (
            <tr key={r.id}>
              <td className="px-2">{r.quote}</td>
              <td className="px-2 tabular-nums">{r.rate}</td>
              <td className="t-meta px-2 text-ink-600">{r.source}</td>
              <td className="t-meta px-2 text-ink-600">{new Date(r.fetchedAt).toLocaleString()}</td>
            </tr>
          ))}
        </Table>
        {ledger.more}
        </>
      ) : <div className="skeleton h-32 rounded-card" aria-hidden="true" />}
      </fieldset>
    </>
  );
}
