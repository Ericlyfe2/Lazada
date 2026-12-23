import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../../lib/api";
import { usePhone } from "../../lib/useMediaQuery";
import { phoneSlice } from "./compact";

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
        data-v={value}
        onChange={(e) => onSave(e.target.value).then(() => setErr(null), (x) => setErr(errText(x)))}
        className="admin-select w-full rounded-badge border border-hairline bg-surface px-1 py-1"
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
        className="admin-switch"
      />
      {err ? <p role="alert" className="t-meta text-mall">{err}</p> : null}
    </div>
  );
}

/**
 * On a phone the rows turn into cards, so each cell must say which column it belongs to.
 * The labels are copied from the header after every render, and the table roles are set
 * explicitly because a table laid out as blocks can lose its meaning for screen readers.
 */
export function Table({ head, children, caption }: { head: string[]; children: ReactNode; caption: string }) {
  const table = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const root = table.current;
    if (!root) return;
    root.querySelectorAll("tbody tr").forEach((row) => {
      row.setAttribute("role", "row");
      Array.from(row.children).forEach((cell, i) => {
        cell.setAttribute("role", "cell");
        const label = head[i];
        if (label && !cell.hasAttribute("colspan")) cell.setAttribute("data-label", label);
        else cell.removeAttribute("data-label");
      });
    });
  });
  return (
    <div className="admin-table-wrap overflow-x-auto rounded-card bg-surface">
      <table ref={table} role="table" className="admin-table t-body w-full border-collapse">
        <caption className="sr-only">{caption}</caption>
        <thead role="rowgroup">
          <tr role="row" className="border-b border-hairline text-left text-ink-600">
            {head.map((h, i) => <th key={`${h}${i}`} role="columnheader" scope="col" className="t-meta px-2 py-2 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup" className="divide-y divide-hairline [&_td]:px-1 [&_td]:py-1.5 [&_td]:align-top">{children}</tbody>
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

/**
 * On a phone, a long read-only list (a history or log) shows its newest `limit` rows with a "Show all" button below;
 * larger screens always show everything. Not for lists of editable rows: an edit can re-sort a row out of view.
 */
export function useShortList<T>(items: readonly T[], limit: number, noun: string): { shown: readonly T[]; more: ReactNode } {
  const phone = usePhone();
  const [all, setAll] = useState(false);
  if (!phone || all) return { shown: items, more: null };
  const { shown, hidden } = phoneSlice(items, limit);
  const more = hidden > 0 ? (
    <button type="button" onClick={() => setAll(true)} className="t-body w-full rounded-pill border border-hairline bg-surface px-4 py-2 font-semibold text-ink-900">
      Show all {items.length} {noun} ({hidden} more)
    </button>
  ) : null;
  return { shown, more };
}
