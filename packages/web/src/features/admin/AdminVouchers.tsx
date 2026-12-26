import { useState, type FormEvent } from "react";
import { adminVoucherCreateSchema, type AdminVoucher, type AdminVoucherStatus } from "@lazaada/shared";
import { ErrorCard } from "../../components/ui/States";
import { inputCls } from "./cells";
import { useAdminList, useAdminMutations, useCan } from "./hooks";

const primary = "rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-60";
const ghost = "rounded-pill border border-pink px-3 py-1 t-meta font-semibold text-pink disabled:opacity-60";
const STATUS: Record<AdminVoucherStatus, { label: string; tone: string }> = {
  LIVE: { label: "Live", tone: "bg-accent-green/10 text-accent-green" },
  SCHEDULED: { label: "Not started", tone: "bg-surface-alt text-ink-900" },
  ALL_CLAIMED: { label: "All claimed", tone: "bg-surface-alt text-ink-900" },
  PAUSED: { label: "Paused", tone: "bg-pink-soft text-mall" },
  ENDED: { label: "Ended", tone: "bg-surface-alt text-ink-600" },
};
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
/** What a date-and-time box gives (the admin's own clock) as a moment in time; "" stays "" so the server's rule names it. */
const moment = (local: string): string => { const t = new Date(local); return Number.isNaN(t.getTime()) ? "" : t.toISOString(); };
/** A moment as the box wants it. */
const local = (iso: string): string => { const t = new Date(iso); return new Date(t.getTime() - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

const EMPTY = { name: "", discount: "", minOrder: "", budget: "", startsAt: "", endsAt: "" };
type Field = keyof typeof EMPTY;
const FIELDS: { key: Field; label: string; hint?: string; type?: string }[] = [
  { key: "name", label: "Name shoppers see" },
  { key: "discount", label: "Discount in USD", hint: "Taken off the items, once per shopper." },
  { key: "minOrder", label: "Minimum order in USD", hint: "Items only, before delivery and the service fee." },
  { key: "budget", label: "Total budget in USD", hint: "The most Lazaada can spend on it." },
  { key: "startsAt", label: "Starts", type: "datetime-local" },
  { key: "endsAt", label: "Ends", type: "datetime-local" },
];

function NewVoucher() {
  const { create } = useAdminMutations("vouchers");
  const [f, setF] = useState(EMPTY);
  const [checked, setChecked] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  // the server's own rules, so what is wrong shows beside its box and not after a round trip
  const body = { ...f, startsAt: moment(f.startsAt), endsAt: moment(f.endsAt) };
  const check = adminVoucherCreateSchema.safeParse(body);
  const wrong = checked && !check.success ? check.error.flatten().fieldErrors : {};
  const v = check.success ? check.data : null;
  const covers = v ? Math.floor(Math.round(Number(v.budget) * 100) / Math.round(Number(v.discount) * 100)) : 0;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    setMade(null);
    if (!v) return;
    create.mutate(v, { onSuccess: () => { setMade(v.name); setF(EMPTY); setChecked(false); } });
  };
  return (
    <form onSubmit={submit} noValidate aria-labelledby="new-voucher" className="space-y-3 rounded-card bg-surface p-3">
      <h2 id="new-voucher" className="t-title">New voucher</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {FIELDS.map(({ key, label, hint, type }) => {
          const error = wrong[key]?.[0];
          return (
            <div key={key}>
              <label htmlFor={`v-${key}`} className="t-meta mb-1 block font-semibold">{label}</label>
              <input id={`v-${key}`} type={type ?? "text"} inputMode={type || key === "name" ? undefined : "decimal"} maxLength={key === "name" ? 60 : undefined} value={f[key]}
                onChange={(e) => setF({ ...f, [key]: e.target.value })} aria-invalid={Boolean(error)} aria-describedby={hint || error ? `v-${key}-note` : undefined} className={`${inputCls} w-full bg-surface`} />
              {error ? <p id={`v-${key}-note`} role="alert" className="t-meta mt-0.5 text-mall">{error}</p> : hint ? <p id={`v-${key}-note`} className="t-meta mt-0.5 text-ink-600">{hint}</p> : null}
            </div>
          );
        })}
      </div>
      <p className="t-meta text-ink-600">Dates are in your time zone, {zone}.</p>
      {v ? (
        <p className="t-body rounded-badge bg-pink-soft p-2" data-testid="voucher-terms">
          Each shopper can take ${Number(v.discount).toFixed(2)} off once, on ${Number(v.minOrder).toFixed(2)} or more of items, from {when(v.startsAt)} to {when(v.endsAt)}.
          The budget covers {covers.toLocaleString()} {covers === 1 ? "shopper" : "shoppers"}. Lazaada pays the discount; shops are paid in full. The discount and minimum cannot be changed afterwards.
        </p>
      ) : null}
      <button type="submit" disabled={create.isPending} className={primary}>{create.isPending ? "Creating…" : "Create voucher"}</button>
      {create.isError ? <p role="alert" className="t-body text-mall">{create.error.message}</p> : null}
      {made ? <p role="status" className="t-body text-accent-green">{made} was created.</p> : null}
    </form>
  );
}

function Voucher({ v, mayManage }: { v: AdminVoucher; mayManage: boolean }) {
  const { patch } = useAdminMutations("vouchers");
  const [edit, setEdit] = useState<{ budget: string; endsAt: string } | null>(null);
  const share = Math.min(100, (v.claimed / v.limit) * 100);
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const body = {
      ...(edit.budget !== v.budget ? { budget: edit.budget } : {}),
      ...(edit.endsAt !== local(v.endsAt) ? { endsAt: moment(edit.endsAt) } : {}),
    };
    if (Object.keys(body).length === 0) return setEdit(null);
    patch.mutate({ id: v.id, body }, { onSuccess: () => setEdit(null) });
  };
  return (
    <li className="space-y-2 rounded-card bg-surface p-3" aria-label={v.name}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="t-body font-semibold [overflow-wrap:anywhere]">{v.name}</p>
          <p className="t-body">${v.discount} off ${v.minOrder} or more</p>
          <p className="t-meta text-ink-600">{when(v.startsAt)} to {when(v.endsAt)}</p>
        </div>
        <span className={`t-badge shrink-0 rounded-badge px-2 py-0.5 font-semibold ${STATUS[v.status].tone}`}>{STATUS[v.status].label}</span>
      </div>
      <div>
        <div role="img" aria-label={`${v.claimed} of ${v.limit} claimed`} className="h-1.5 overflow-hidden rounded-pill bg-surface-alt"><div className="h-full bg-pink" style={{ width: `${share}%` }} /></div>
        <dl className="t-meta mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ink-600 tabular-nums">
          <div className="flex gap-1"><dt>Claimed</dt><dd className="font-semibold text-ink-900">{v.claimed} of {v.limit}</dd></div>
          <div className="flex gap-1"><dt>On orders</dt><dd className="font-semibold text-ink-900">{v.used} (${v.given})</dd></div>
          <div className="flex gap-1"><dt>Budget</dt><dd className="font-semibold text-ink-900">${v.budget}</dd></div>
        </dl>
      </div>
      {mayManage && edit ? (
        <form onSubmit={save} className="flex flex-wrap items-end gap-2 border-t border-hairline pt-2">
          <label className="t-meta font-semibold">Budget in USD<input inputMode="decimal" required value={edit.budget} onChange={(e) => setEdit({ ...edit, budget: e.target.value })} className={`${inputCls} mt-1 block w-32 bg-surface font-normal`} /></label>
          <label className="t-meta font-semibold">Ends<input type="datetime-local" required value={edit.endsAt} onChange={(e) => setEdit({ ...edit, endsAt: e.target.value })} className={`${inputCls} mt-1 block bg-surface font-normal`} /></label>
          <button type="submit" disabled={patch.isPending} className={ghost}>Save</button>
          <button type="button" onClick={() => { setEdit(null); patch.reset(); }} className="t-meta px-2 py-1 underline underline-offset-2">Cancel</button>
        </form>
      ) : null}
      {mayManage && !edit ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setEdit({ budget: v.budget, endsAt: local(v.endsAt) })} aria-label={`Change budget or end date of ${v.name}`} className={ghost}>Change budget or end date</button>
          {v.status !== "ENDED" ? <button type="button" disabled={patch.isPending} onClick={() => patch.mutate({ id: v.id, body: { paused: v.status !== "PAUSED" } })} aria-label={`${v.status === "PAUSED" ? "Resume" : "Pause"} ${v.name}`} className={ghost}>{v.status === "PAUSED" ? "Resume" : "Pause"}</button> : null}
          {v.status === "PAUSED" ? <p className="t-meta text-ink-600">Nobody can claim it or use it at checkout until you resume it.</p> : null}
        </div>
      ) : null}
      {patch.isError ? <p role="alert" className="t-meta text-mall">{patch.error.message}</p> : null}
      <p className="t-meta text-ink-600">Created by {v.createdBy}, {when(v.createdAt)}</p>
    </li>
  );
}

export function AdminVouchers() {
  const mayManage = useCan("vouchers:manage");
  const list = useAdminList<AdminVoucher>("vouchers");
  return (
    <>
      {mayManage ? <NewVoucher /> : <p className="t-meta text-ink-600">Your role can view vouchers but not create or change them.</p>}
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.isPending ? <div className="skeleton h-32 rounded-card" aria-hidden="true" /> : null}
      {list.data?.items.length === 0 ? <p className="t-body rounded-card bg-surface p-3 text-ink-600">There are no vouchers. Shoppers see an empty Vouchers page until you create one.</p> : null}
      {list.data?.items.length ? <ul aria-label="Vouchers" className="grid gap-3 lg:grid-cols-2">{list.data.items.map((v) => <Voucher key={v.id} v={v} mayManage={mayManage} />)}</ul> : null}
    </>
  );
}
