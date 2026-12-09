import { useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../../../lib/api";

/** Money arrives as strings of minor units (pesewas, cents). Never as floats. */
export function money(minor: string | number | null | undefined, currency = "GHS"): string {
  if (minor === null || minor === undefined || minor === "") return "—";
  const neg = String(minor).startsWith("-");
  const digits = String(minor).replace("-", "").padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${currency === "GHS" ? "GH₵" : `${currency} `}${whole}.${digits.slice(-2)}`;
}
/** GHS per unit, scaled 1e8, as a plain decimal. */
export function rateText(scaled: string | null | undefined): string {
  if (!scaled) return "—";
  const s = scaled.padStart(9, "0");
  return `${s.slice(0, -8)}.${s.slice(-8).replace(/0+$/, "").padEnd(2, "0")}`;
}
export const bps = (n: number | null | undefined): string => (n === null || n === undefined ? "—" : `${(n / 100).toFixed(1)}%`);
export const when = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString() : "—");
export const errMsg = (e: unknown): string => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : "Something went wrong");

export function useSourcing<T>(path: string, enabled = true) {
  return useQuery({ queryKey: ["admin", "sourcing", path], queryFn: () => api<T>(`/admin/sourcing${path}`), enabled, placeholderData: keepPreviousData });
}

export function useSend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { method: "POST" | "PUT" | "PATCH" | "DELETE"; path: string; body?: unknown }) => api<unknown>(`/admin/sourcing${v.path}`, { method: v.method, ...(v.body !== undefined ? { body: v.body } : {}) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
}

/** Sends one file as the request body (a supplier feed). */
export function useUpload() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { path: string; file: File }) => api<{ filename: string; products: number; format: string }>(`/admin/sourcing${v.path}`, { method: "PUT", file: v.file }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
}

/** Runs an action and shows its outcome (or the server's reason) next to the button. */
export function useAction() {
  const send = useSend();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body: unknown, done: string): Promise<boolean> => {
    setNote(null);
    try {
      await send.mutateAsync({ method, path, body });
      setNote({ ok: true, text: done });
      return true;
    } catch (e) {
      setNote({ ok: false, text: errMsg(e) });
      return false;
    }
  };
  return { run, note, busy: send.isPending, clear: () => setNote(null) };
}

export function Note({ note }: { note: { ok: boolean; text: string } | null }) {
  if (!note) return null;
  return <p role={note.ok ? "status" : "alert"} className={`t-meta ${note.ok ? "text-accent-green" : "text-mall"}`}>{note.text}</p>;
}

type Tone = "green" | "gold" | "red" | "grey" | "pink";
const TONE: Record<Tone, string> = { green: "bg-[#e6f6ee] text-[#0c7a46]", gold: "bg-[#fff4d6] text-[#8a6200]", red: "bg-[#fde8ec] text-[#b00030]", grey: "bg-[#eeeeee] text-ink-600", pink: "bg-pink-soft text-[#a80050]" };
export function Badge({ tone = "grey", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span title={title} className={`t-meta inline-block whitespace-nowrap rounded-pill px-2 py-0.5 font-semibold ${TONE[tone]}`}>{children}</span>;
}

const STATUS_TONE: Record<string, Tone> = {
  PUBLISHED: "green", IMPORTED: "pink", APPROVED: "green", DISCOVERED: "grey", IMPORT_PENDING: "grey", IMPORTING: "gold", NEEDS_REVIEW: "gold", PRICE_REVIEW: "gold", OUT_OF_STOCK: "gold",
  SUPPLIER_UNAVAILABLE: "red", SUSPENDED: "red", ARCHIVED: "grey", IMPORT_FAILED: "red",
  CONNECTED: "green", DRAFT: "grey", AWAITING_CREDENTIALS: "gold", ERROR: "red", DISCONNECTED: "grey", VERIFIED: "green", UNVERIFIED: "gold",
  QUEUED: "grey", RUNNING: "gold", SUCCEEDED: "green", FAILED: "red", CANCELLED: "grey",
  PENDING: "gold", SUBMITTED: "pink", CONFIRMED: "pink", REJECTED: "red", SHIPPED: "pink", DELIVERED: "green",
  INFO: "grey", WARN: "gold", IMPLEMENTED: "green", AWAITING_VERIFICATION: "gold",
};
export const label = (s: string): string => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status] ?? "grey"}>{label(status)}</Badge>;

export function Tabs({ tabs, value, onChange }: { tabs: [id: string, text: string][]; value: string; onChange: (id: string) => void }) {
  return (
    <div role="tablist" className="flex flex-wrap gap-1">
      {tabs.map(([id, text]) => (
        <button key={id} role="tab" type="button" aria-selected={value === id} onClick={() => onChange(id)}
          className={`t-body rounded-pill px-4 py-1.5 transition-colors ${value === id ? "bg-pink font-semibold text-white" : "bg-surface text-ink-600 hover:bg-pink-soft"}`}>{text}</button>
      ))}
    </div>
  );
}

export function Card({ title, children, aside }: { title?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-card bg-surface p-3 md:p-4">
      {title || aside ? <div className="mb-2 flex flex-wrap items-center justify-between gap-2">{title ? <h2 className="t-title">{title}</h2> : <span />}{aside}</div> : null}
      {children}
    </section>
  );
}

export const Btn = ({ children, onClick, disabled, kind = "solid", type = "button", title }: { children: ReactNode; onClick?: () => void; disabled?: boolean; kind?: "solid" | "ghost" | "danger"; type?: "button" | "submit"; title?: string }) => (
  <button type={type} title={title} disabled={disabled} onClick={onClick}
    className={`admin-btn rounded-pill px-4 py-1.5 t-body font-semibold disabled:opacity-50 ${kind === "solid" ? "bg-pink text-white" : kind === "danger" ? "border border-mall text-mall" : "border border-pink text-pink"}`}>{children}</button>
);

/** A small bar chart in plain SVG: values are real counts, bars are never faked to look fuller. */
export function Bars({ data, label: aria }: { data: { key: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <figure aria-label={aria} className="m-0">
      <svg viewBox={`0 0 ${Math.max(data.length, 1) * 24} 80`} className="h-28 w-full" role="img" aria-label={aria}>
        {data.map((d, i) => {
          const h = d.value === 0 ? 1 : Math.max(3, (d.value / max) * 66);
          return (
            <g key={d.key}>
              <rect x={i * 24 + 4} y={70 - h} width={16} height={h} rx={3} className="fill-pink"><title>{`${d.key}: ${d.value}`}</title></rect>
              <text x={i * 24 + 12} y={79} textAnchor="middle" className="fill-ink-600" fontSize="6">{d.key.slice(-2)}</text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function Meter({ rows }: { rows: { label: string; value: number; tone?: Tone }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.label} className="t-meta flex items-center gap-2">
          <span className="w-36 shrink-0 truncate text-ink-600">{r.label}</span>
          <span className="h-2.5 flex-1 overflow-hidden rounded-pill bg-[#f1f1f1]"><span className="block h-full rounded-pill bg-pink transition-all duration-500" style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <span className="w-10 text-right tabular-nums">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

export function Loading() {
  return <div className="skeleton h-32 rounded-card" aria-hidden="true" />;
}
