import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { ADMIN_ROLES, ROLE_LABELS, can, type AdminUser, type AdminUserDetail, type AdminUserStats } from "@lazaada/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { useAuth } from "../../providers/AuthProvider";
import { Pager, Table, inputCls } from "./cells";
import { usePagedList } from "./hooks";

const STATUS_OPTIONS = ["", "ACTIVE", "SUSPENDED", "DISABLED"] as const;
const DELETED_OPTIONS = [["active","Active accounts"],["deleted","Deleted"],["all","All"]] as const;
const SORTS = [["newest","Newest"],["oldest","Oldest"],["email","Email"],["last_login","Last login"],["orders","Orders"]] as const;

function Stat({ label, value }: { label: string; value: number | string }) {
  return <div className="rounded-card border border-hairline bg-surface p-3"><p className="t-meta text-ink-600">{label}</p><p className="mt-1 text-2xl font-semibold text-ink-900">{value}</p></div>;
}

function badge(status: string) {
  const tone = status === "ACTIVE" ? "bg-green-100 text-green-800" : status === "SUSPENDED" ? "bg-amber-100 text-amber-800" : status === "DELETED" || status === "DISABLED" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700";
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{status}</span>;
}

function fmt(v: string | null | undefined) { return v ? new Date(v).toLocaleString() : "—"; }

export function AdminUsers() {
  const { user: me } = useAuth();
  const qc = useQueryClient();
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
  const detail = useQuery({ queryKey: ["admin","users","detail",selectedId], queryFn: () => api<AdminUserDetail>(`/admin/users/${selectedId}`), enabled: Boolean(selectedId) });

  const invalidate = async () => { await qc.invalidateQueries({ queryKey:["admin"] }); if (selectedId) await qc.invalidateQueries({ queryKey:["admin","users","detail",selectedId] }); };
  const post = (path: string, body?: unknown) => api(path, { method:"POST", body });
  const patch = (path: string, body?: unknown) => api(path, { method:"PATCH", body });
  const del = (path: string, body?: unknown) => api(path, { method:"DELETE", body });

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setErr(null); setMsg(null);
    try { await fn(); await invalidate(); setMsg(label); } catch (e) { setErr(e instanceof Error && e.message ? e.message : "Action failed"); }
  };

  const [edit, setEdit] = useState({ firstName:"", lastName:"", phone:"", locale:"" });
  const [statusReason, setStatusReason] = useState("");
  const [resetReason, setResetReason] = useState("");
  const openUser = (id: string) => { const next = new URLSearchParams(sp); next.set("id", id); setSp(next, { replace: true }); };
  const closeUser = () => { const next = new URLSearchParams(sp); next.delete("id"); setSp(next, { replace: true }); };

  const d = detail.data;
  // The edit form always starts from the loaded account (also when opened from a link with ?id=).
  useEffect(() => {
    if (d) setEdit({ firstName: d.firstName ?? "", lastName: d.lastName ?? "", phone: d.phone ?? "", locale: "" });
  }, [d?.id]);
  // Hints only: the server enforces the same table on every request.
  const canManageRoles = can(me?.adminRole ?? null, "admins:manage");
  const canManageUsers = can(me?.adminRole ?? null, "customers:manage");
  const isSelf = d?.id === me?.id;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="t-title text-ink-900">User Management &amp; Security</h2>
          <p className="t-body text-ink-600">Real account records, role controls, account status, and admin-assisted recovery.</p>
        </div>
      </div>

      {stats.data ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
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

      {msg ? <p className="rounded-card bg-green-50 px-3 py-2 t-body text-green-800" role="status">{msg}</p> : null}
      {err ? <p className="rounded-card bg-red-50 px-3 py-2 t-body text-red-800" role="alert">{err}</p> : null}

      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Users" head={["User", "Role / access", "Status", "Auth", "Orders", "Created / last login", ""]}>
          {list.data.items.map((u) => {
            const name = [u.firstName,u.lastName].filter(Boolean).join(" ") || "—";
            const statusLabel = u.deletedAt ? "DELETED" : u.status;
            return (
              <tr key={u.id} className="border-t border-hairline align-top">
                <td className="px-2 py-2">
                  <div className="font-medium text-ink-900">{name}</div>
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

      {selectedId ? (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30" role="dialog" aria-modal="true" aria-label="User details">
          <div className="h-full w-full max-w-3xl overflow-y-auto bg-surface p-4 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-hairline pb-3">
              <div>
                <h3 className="t-title text-ink-900">User details</h3>
                <p className="t-body text-ink-600">Inspect account, security state, and admin actions.</p>
              </div>
              <button type="button" onClick={closeUser} className="rounded-md border border-hairline px-3 py-1.5">Close</button>
            </div>

            {detail.isLoading ? <p className="mt-4 t-body text-ink-600">Loading user…</p> : null}
            {detail.isError ? <div className="mt-4"><ErrorCard onRetry={() => void detail.refetch()} /></div> : null}
            {d ? (
              <div className="mt-4 space-y-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="rounded-card border border-hairline p-3">
                    <h4 className="font-semibold text-ink-900">Personal / contact</h4>
                    <dl className="mt-2 space-y-1 text-sm">
                      <div><dt className="inline text-ink-500">Name: </dt><dd className="inline text-ink-900">{[d.firstName,d.lastName].filter(Boolean).join(" ") || "—"}</dd></div>
                      <div><dt className="inline text-ink-500">Email: </dt><dd className="inline text-ink-900">{d.email || "—"}</dd></div>
                      <div><dt className="inline text-ink-500">Phone: </dt><dd className="inline text-ink-900">{d.phone || "—"}</dd></div>
                      <div><dt className="inline text-ink-500">Locale / currency: </dt><dd className="inline text-ink-900">{d.locale} / {d.displayCurrency}</dd></div>
                    </dl>
                  </div>
                  <div className="rounded-card border border-hairline p-3">
                    <h4 className="font-semibold text-ink-900">Account / security</h4>
                    <dl className="mt-2 space-y-1 text-sm">
                      <div><dt className="inline text-ink-500">User ID: </dt><dd className="inline font-mono text-ink-900">{d.id}</dd></div>
                      <div><dt className="inline text-ink-500">Status: </dt><dd className="inline">{badge(d.deletedAt ? "DELETED" : d.status)}</dd></div>
                      <div><dt className="inline text-ink-500">Role: </dt><dd className="inline text-ink-900">{d.isAdmin ? (d.adminRole ? ROLE_LABELS[d.adminRole] : "Admin (no role)") : "Customer"}</dd></div>
                      <div><dt className="inline text-ink-500">Auth providers: </dt><dd className="inline text-ink-900">{[d.hasGoogleAuth?"google/neon":"", d.hasFacebookAuth?"facebook":"", d.hasPhoneAuth?"phone":"", d.hasPassword?"local password":""].filter(Boolean).join(", ") || "unknown"}</dd></div>
                      <div><dt className="inline text-ink-500">Email state: </dt><dd className="inline text-ink-900">{d.emailVerifiedHint}</dd></div>
                      <div><dt className="inline text-ink-500">Created: </dt><dd className="inline text-ink-900">{fmt(d.createdAt)}</dd></div>
                      <div><dt className="inline text-ink-500">Last login: </dt><dd className="inline text-ink-900">{fmt(d.lastLoginAt)}</dd></div>
                      <div><dt className="inline text-ink-500">Session version: </dt><dd className="inline text-ink-900">{d.sessionVersion}</dd></div>
                      <div><dt className="inline text-ink-500">Must change password: </dt><dd className="inline text-ink-900">{d.mustChangePassword ? "Yes (flag only: not yet enforced at sign-in)" : "No"}</dd></div>
                    </dl>
                  </div>
                </div>

                <div className="rounded-card border border-hairline p-3">
                  <h4 className="font-semibold text-ink-900">Edit user info</h4>
                  <p className="t-body text-ink-600 text-sm">Authorized admins only. Email/auth identity is not changed here.</p>
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <label className="text-sm">First name<input className={`${inputCls} mt-1 w-full`} value={edit.firstName} onChange={e=>setEdit(s=>({...s,firstName:e.target.value}))} /></label>
                    <label className="text-sm">Last name<input className={`${inputCls} mt-1 w-full`} value={edit.lastName} onChange={e=>setEdit(s=>({...s,lastName:e.target.value}))} /></label>
                    <label className="text-sm">Phone<input className={`${inputCls} mt-1 w-full`} value={edit.phone} onChange={e=>setEdit(s=>({...s,phone:e.target.value}))} /></label>
                    <label className="text-sm">Locale<input className={`${inputCls} mt-1 w-full`} value={edit.locale || d.locale} onChange={e=>setEdit(s=>({...s,locale:e.target.value}))} /></label>
                  </div>
                  <div className="mt-3">
                    <button type="button" className="rounded-md bg-ink-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!canManageUsers || !!d.deletedAt}
                      onClick={() => void act("User profile updated.", () => patch(`/admin/users/${d.id}/profile`, { firstName: edit.firstName, lastName: edit.lastName, phone: edit.phone, locale: edit.locale || d.locale }))}>Save profile</button>
                  </div>
                </div>

                <div className="rounded-card border border-hairline p-3">
                  <h4 className="font-semibold text-ink-900">Role &amp; access</h4>
                  <p className="t-body text-ink-600 text-sm">Only Super Admin can change roles. You cannot change your own role.</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <select aria-label="Role" defaultValue={d.isAdmin ? (d.adminRole ?? "") : ""} className={`${inputCls} min-w-[14rem]`} id="role-select" disabled={!canManageRoles || isSelf || !!d.deletedAt}>
                      <option value="">No admin access</option>
                      {ADMIN_ROLES.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                    </select>
                    <button type="button" className="rounded-md border border-hairline px-3 py-2 text-sm disabled:opacity-50" disabled={!canManageRoles || isSelf || !!d.deletedAt}
                      onClick={() => {
                        const el = document.getElementById("role-select") as HTMLSelectElement | null;
                        const value = el?.value ?? "";
                        const body = value ? { isAdmin: true, role: value } : { isAdmin: false };
                        void act("Role/access updated.", () => patch(`/admin/users/${d.id}/role`, body));
                      }}>Save role</button>
                    {isSelf ? <span className="text-xs text-ink-500">You cannot change your own role.</span> : null}
                  </div>
                </div>

                <div className="rounded-card border border-hairline p-3">
                  <h4 className="font-semibold text-ink-900">Account status</h4>
                  <p className="t-body text-ink-600 text-sm">Suspending/disabling revokes active cookie sessions for this account.</p>
                  <label className="mt-3 block text-sm">Reason (optional)<input className={`${inputCls} mt-1 w-full`} value={statusReason} onChange={e=>setStatusReason(e.target.value)} placeholder="Reason for status change" /></label>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(["ACTIVE","SUSPENDED","DISABLED"] as const).map(s => (
                      <button key={s} type="button" disabled={!canManageUsers || !!d.deletedAt || (isSelf && s!=="ACTIVE")}
                        className={`rounded-md px-3 py-2 text-sm border ${d.status===s?"bg-ink-900 text-white border-ink-900":"border-hairline"} disabled:opacity-50`}
                        onClick={() => void act(`User marked ${s.toLowerCase()}.`, () => patch(`/admin/users/${d.id}/status`, { status: s, reason: statusReason || undefined }))}>{s}</button>
                    ))}
                    {!d.deletedAt ? (
                      <button type="button" disabled={!canManageUsers || isSelf} className="rounded-md border border-red-300 px-3 py-2 text-sm text-red-700 disabled:opacity-50"
                        onClick={() => { const reason = window.prompt("Reason for deleting this user (optional):") ?? ""; if (!window.confirm("Soft-delete this user? They will be signed out and disabled.")) return; void act("User deleted (soft delete).", () => del(`/admin/users/${d.id}`, { confirm: true, reason: reason || undefined })); }}>Delete (soft)</button>
                    ) : (
                      <button type="button" disabled={!canManageUsers} className="rounded-md border border-green-300 px-3 py-2 text-sm text-green-700 disabled:opacity-50"
                        onClick={() => void act("User restored.", () => post(`/admin/users/${d.id}/restore`))}>Restore</button>
                    )}
                  </div>
                </div>
                <div className="rounded-card border border-hairline p-3">
                  <h4 className="font-semibold text-ink-900">Password &amp; recovery</h4>
                  <p className="t-body text-ink-600 text-sm">Sends a single-use, time-limited reset link to the user's verified email. The raw token is never shown or stored.</p>
                  <div className="mt-2 grid gap-2 text-sm md:grid-cols-2">
                    <div><span className="text-ink-500">Last reset requested:</span> <span className="text-ink-900">{fmt(d.reset.lastRequestedAt)}</span></div>
                    <div><span className="text-ink-500">Delivery:</span> <span className="text-ink-900">{d.reset.lastDeliveryStatus ?? "—"}</span></div>
                    <div><span className="text-ink-500">Active reset token:</span> <span className="text-ink-900">{d.reset.hasActiveToken ? `Yes (expires ${fmt(d.reset.activeTokenExpiresAt)})` : "No"}</span></div>
                    <div><span className="text-ink-500">Last reset used:</span> <span className="text-ink-900">{fmt(d.reset.lastUsedAt)}</span></div>
                  </div>
                  <label className="mt-3 block text-sm">Internal reason (optional)<input className={`${inputCls} mt-1 w-full`} value={resetReason} onChange={e=>setResetReason(e.target.value)} placeholder="Reason for reset" /></label>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="rounded-md bg-ink-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={!canManageUsers || !!d.deletedAt}
                      onClick={() => void act("Password reset email sent (if delivery is configured).", () => post(`/admin/users/${d.id}/password-reset`, { reason: resetReason || undefined }))}>Send reset link</button>
                    <button type="button" className="rounded-md border border-hairline px-3 py-2 text-sm disabled:opacity-50" disabled={!canManageUsers || !!d.deletedAt}
                      onClick={() => void act("Sessions revoked for this user.", () => post(`/admin/users/${d.id}/revoke-sessions`))}>Revoke sessions</button>
                    <button type="button" className="rounded-md border border-hairline px-3 py-2 text-sm disabled:opacity-50" disabled={!canManageUsers || !!d.deletedAt || !d.hasPassword}
                      onClick={() => void act("Sessions revoked and the account flagged for a password change.", () => post(`/admin/users/${d.id}/force-password-change`))}>Force password change</button>
                  </div>
                  {!d.email ? <p className="mt-2 text-xs text-amber-700">No email on file. Admin reset link cannot be delivered; use account support/recovery flow appropriate for this phone-only account.</p> : null}
                  {d.hasGoogleAuth && !d.hasPassword && !d.hasPhoneAuth ? <p className="mt-2 text-xs text-amber-700">This account signs in through the identity provider. A reset link cannot change that password; the customer must use the sign-in page's "Forgot password".</p> : null}
                </div>

                <div className="rounded-card border border-hairline p-3">
                  <h4 className="font-semibold text-ink-900">Recent sign-ins</h4>
                  <p className="mt-0.5 text-xs text-ink-500">Where and on what device this account last signed in. For security review.</p>
                  {d.recentLogins.length === 0 ? <p className="mt-2 text-sm text-ink-600">No sign-ins recorded since login history was enabled.</p> : (
                    <div className="mt-2 overflow-x-auto">
                      <table className="min-w-full text-sm">
                        <thead><tr className="text-left text-ink-500"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">IP address</th><th className="py-1 pr-3">Location</th><th className="py-1 pr-3">Device</th></tr></thead>
                        <tbody>
                          {d.recentLogins.map((l, i) => (
                            <tr key={`${l.at}-${i}`} className="border-t border-hairline align-top">
                              <td className="py-1 pr-3 whitespace-nowrap">{fmt(l.at)}</td>
                              <td className="py-1 pr-3 font-mono text-xs">{l.ip ?? "—"}</td>
                              <td className="py-1 pr-3">{l.location ?? "—"}</td>
                              <td className="py-1 pr-3">{l.device}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="rounded-card border border-hairline p-3">
                  <h4 className="font-semibold text-ink-900">Recent security/admin actions</h4>
                  {d.recentSecurityActions.length === 0 ? <p className="mt-2 text-sm text-ink-600">No recorded admin actions for this user yet.</p> : (
                    <div className="mt-2 overflow-x-auto">
                      <table className="min-w-full text-sm">
                        <thead><tr className="text-left text-ink-500"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Actor</th><th className="py-1 pr-3">Action</th><th className="py-1 pr-3">Status</th></tr></thead>
                        <tbody>
                          {d.recentSecurityActions.map(a => (
                            <tr key={a.id} className="border-t border-hairline align-top">
                              <td className="py-1 pr-3 whitespace-nowrap">{fmt(a.at)}</td>
                              <td className="py-1 pr-3">{a.admin}{a.role ? <span className="text-ink-500"> ({a.role})</span> : null}</td>
                              <td className="py-1 pr-3 font-mono text-xs">{a.action}</td>
                              <td className="py-1 pr-3">{a.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
