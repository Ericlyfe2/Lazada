import { useState, type ReactNode } from "react";
import { ApiError } from "../../lib/api";

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : "Save failed");

/** Click to edit; Enter or blur saves, Escape cancels. Server validation errors stay visible inline. */
export function TextCell({ value, onSave, label, placeholder = "—", mono = false }: {
  value: string;
  onSave: (v: string) => Promise<unknown>;
  label: string;
  placeholder?: string;
  mono?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const commit = async () => {
    if (busy) return;
    if (draft === value) {
      setEditing(false);
      setErr(null);
      return;
    }
    setBusy(true);
    try {
      await onSave(draft);
      setEditing(false);
      setErr(null);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        aria-label={`Edit ${label}`}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className={`min-h-7 w-full rounded-badge px-1.5 py-1 text-left hover:bg-pink-soft ${mono ? "tabular-nums" : ""} ${value ? "" : "text-ink-400"}`}
      >
        {value || placeholder}
      </button>
    );
  }
  return (
    <div>
      <input
        autoFocus
        aria-label={label}
        value={draft}
        readOnly={busy}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void commit();
          if (e.key === "Escape") {
            setEditing(false);
            setErr(null);
          }
        }}
        className="w-full rounded-badge border border-pink px-1.5 py-1 outline-none"
      />
      {err ? <p role="alert" className="t-meta mt-0.5 text-mall">{err}</p> : null}
    </div>
  );
}

/** An emptied box is not zero: NaN is sent as null, which the server refuses. */
export const typedNumber = (v: string): number => (v.trim() === "" ? NaN : Number(v));

export function SelectCell({ value, options, onSave, label }: {
  value: string;
  options: { value: string; label: string }[];
  onSave: (v: string) => Promise<unknown>;
  label: string;
}) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onSave(e.target.value).then(() => setErr(null), (x) => setErr(errText(x)))}
        className="w-full rounded-badge border border-hairline bg-surface px-1 py-1"
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {err ? <p role="alert" className="t-meta text-mall">{err}</p> : null}
    </div>
  );
}

export function ToggleCell({ checked, onSave, label }: { checked: boolean; onSave: (v: boolean) => Promise<unknown>; label: string }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(e) => void onSave(e.target.checked).then(() => setErr(null), (x) => setErr(errText(x)))}
        className="h-4 w-4 accent-[var(--brand-pink)]"
      />
      {err ? <p role="alert" className="t-meta text-mall">{err}</p> : null}
    </div>
  );
}

export function Table({ head, children, caption }: { head: string[]; children: ReactNode; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-card bg-surface">
      <table className="t-body w-full min-w-[720px] border-collapse">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-hairline text-left text-ink-600">
            {head.map((h) => <th key={h} scope="col" className="t-meta px-2 py-2 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline [&_td]:px-1 [&_td]:py-1.5 [&_td]:align-top">{children}</tbody>
      </table>
    </div>
  );
}

export const inputCls = "t-body rounded-badge border border-hairline px-2 py-1.5";

export function Pager({ data, noun, onPage }: { data: { total: number; page: number; take: number } | undefined; noun: string; onPage: (page: number) => void }) {
  if (!data) return null;
  const { total, page, take } = data;
  const first = total === 0 ? 0 : (page - 1) * take + 1;
  const button = "t-body rounded-pill border border-hairline bg-surface px-4 py-1.5 disabled:opacity-50";
  return (
    <nav aria-label={`${noun} pages`} className="flex flex-wrap items-center justify-end gap-2">
      <p className="t-meta mr-auto rounded-badge bg-surface px-2 py-1 text-ink-600" aria-live="polite">{first}–{Math.min(page * take, total)} of {total} {noun}</p>
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className={button}>Previous</button>
      <button type="button" disabled={page * take >= total} onClick={() => onPage(page + 1)} className={button}>Next</button>
    </nav>
  );
}
