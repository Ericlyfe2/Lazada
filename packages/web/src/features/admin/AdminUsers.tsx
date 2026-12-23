import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { ADMIN_ROLES, ROLE_LABELS, type AdminUser, type AdminUserStats } from "@lazaada/shared";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { MemberPanel } from "./MemberPanel";
import { Pager, Table, inputCls } from "./cells";
import { usePagedList } from "./hooks";

const STATUS_OPTIONS = ["", "ACTIVE", "SUSPENDED", "DISABLED"] as const;
const DELETED_OPTIONS = [["active","Active accounts"],["deleted","Deleted"],["all","All"]] as const;
const SORTS = [["newest","Newest"],["oldest","Oldest"],["email","Email"],["last_login","Last login"],["orders","Orders"]] as const;

function Stat({ label, value }: { label: string; value: number | string }) {
  return <div className="rounded-card border border-hairline bg-surface p-2 md:p-3"><p className="t-meta text-ink-600">{label}</p><p className="mt-1 text-lg font-semibold text-ink-900 md:text-2xl">{value}</p></div>;
}

function badge(status: string) {
  const tone = status === "ACTIVE" ? "bg-green-100 text-green-800" : status === "SUSPENDED" ? "bg-amber-100 text-amber-800" : status === "DELETED" || status === "DISABLED" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700";
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{status}</span>;
}

function fmt(v: string | null | undefined) { return v ? new Date(v).toLocaleString() : "—"; }

export function AdminUsers() {
  const [sp, setSp] = useSearchParams();
  const selectedId = sp.get("id") ?? "";
  const [q, setQ] = useState(sp.get("q") ?? "");
  const [status, setStatus] = useState(sp.get("status") ?? "");
  const [role, setRole] = useState(sp.get("role") ?? "");
  const [deleted, setDeleted] = useState(sp.get("deleted") ?? "active");
  const [sort, setSort] = useState(sp.get("sort") ?? "newest");
  const filters = useMemo(() => ({ q: q.trim(), ...(status?{status}:{}) , ...(role?{role}:{}) , deleted, sort }), [q,status,role,deleted,sort]);
  const list = usePagedList<AdminUser>("users", filters);
  const stats = useQuery({ queryKey: ["admin","user-stats"], queryFn: () => api<AdminUserStats>("/admin/user-stats") });

  const openUser = (id: string) => { const next = new URLSearchParams(sp); next.set("id", id); setSp(next, { replace: true }); };
  const closeUser = () => { const next = new URLSearchParams(sp); next.delete("id"); setSp(next, { replace: true }); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="t-title text-ink-900">User Management &amp; Security</h2>
          <p className="t-body text-ink-600">Real account records, role controls, account status, and admin-assisted recovery.</p>
        </div>
      </div>

      {stats.data ? (
        <div className="grid grid-cols-3 gap-2 md:grid-cols-4 md:gap-3 xl:grid-cols-7">
          <Stat label="Total users" value={stats.data.total} />
          <Stat label="Active" value={stats.data.active} />
          <Stat label="Suspended" value={stats.data.suspended} />
          <Stat label="Disabled" value={stats.data.disabled} />
          <Stat label="Deleted" value={stats.data.deleted} />
          <Stat label="Admins" value={stats.data.admins} />
          <Stat label="New (7d)" value={stats.data.newThisWeek} />
        </div>
      ) : stats.isError ? <ErrorCard onRetry={() => void stats.refetch()} /> : <div className="t-body text-ink-600">Loading stats…</div>}

      <div className="grid gap-3 rounded-card border border-hairline bg-surface p-3 md:grid-cols-5">
        <input aria-label="Search users" placeholder="Search email, name, phone, ID…" value={q} onChange={(e)=>setQ(e.target.value)} className={`${inputCls} bg-surface md:col-span-2`} />
        <select aria-label="Status filter" value={status} onChange={(e)=>setStatus(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">All statuses</option>
          {STATUS_OPTIONS.filter(Boolean).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select aria-label="Role filter" value={role} onChange={(e)=>setRole(e.target.value)} className={`${inputCls} bg-surface`}>
          <option value="">All roles</option>
          {ADMIN_ROLES.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
        </select>
        <select aria-label="Sort users" value={sort} onChange={(e)=>setSort(e.target.value)} className={`${inputCls} bg-surface`}>
          {SORTS.map(([v,l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <div className="flex gap-2 md:col-span-5">
          {DELETED_OPTIONS.map(([v,l]) => <button key={v} type="button" onClick={()=>setDeleted(v)} className={`rounded-full px-3 py-1.5 text-sm ${deleted===v?"bg-ink-900 text-white":"bg-slate-100 text-ink-700"}`}>{l}</button>)}
        </div>
      </div>

      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Users" head={["User", "Role / access", "Status", "Auth", "Orders", "Created / last login", ""]}>
          {list.data.items.map((u) => {
            const name = [u.firstName,u.lastName].filter(Boolean).join(" ") || "—";
            const statusLabel = u.deletedAt ? "DELETED" : u.status;
            return (
              <tr key={u.id} className="border-t border-hairline align-top">
                <td className="px-2 py-2">
                  <div className="font-medium text-ink-900">{name} <span className="t-meta text-ink-600">@{u.username}</span></div>
                  <div className="text-ink-600">{u.email || "No email (phone account)"}</div>
                  <div className="text-ink-500 text-xs">{u.phone || "No phone"} · <span className="font-mono">{u.id.slice(0,8)}</span></div>
                </td>
                <td className="px-2 py-2">
                  <div>{u.isAdmin ? <span className="font-medium text-ink-900">{u.adminRole ? ROLE_LABELS[u.adminRole] : "Admin (no role)"}</span> : <span className="text-ink-600">Customer</span>}</div>
                  {u.shop ? <div className="text-xs text-ink-500">Shop: {u.shop}</div> : null}
                </td>
                <td className="px-2 py-2">{badge(statusLabel)}</td>
                <td className="px-2 py-2"><span className="text-xs uppercase tracking-wide text-ink-600">{u.authProvider}</span></td>
                <td className="px-2 py-2">{u.orders}</td>
                <td className="px-2 py-2">
                  <div>{fmt(u.createdAt)}</div>
                  <div className="text-xs text-ink-500">Last login: {fmt(u.lastLoginAt)}</div>
                </td>
                <td className="px-2 py-2"><button type="button" onClick={() => openUser(u.id)} className="rounded-md border border-hairline px-2 py-1 text-sm hover:bg-slate-50">View</button></td>
              </tr>
            );
          })}
        </Table>
      ) : <div className="t-body text-ink-600">Loading users…</div>}
      {list.data ? <Pager data={list.data} noun="users" onPage={list.setPage} /> : null}

      {selectedId ? <MemberPanel key={selectedId} id={selectedId} onClose={closeUser} /> : null}
    </div>
  );
}
