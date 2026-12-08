import { useState } from "react";
import { ADMIN_ROLES, ROLE_LABELS, type AdminRole, type AdminUser } from "@lazaada/shared";
import { ErrorCard } from "../../components/ui/States";
import { useAuth } from "../../providers/AuthProvider";
import { Pager, Table, inputCls } from "./cells";
import { useAdminMutations, usePagedList } from "./hooks";

export function AdminUsers() {
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const list = usePagedList<AdminUser>("users", { q: q.trim() });
  const { patch } = useAdminMutations("users");
  // Mirrors the server rule; the PATCH is refused for anyone else even if this is bypassed.
  const canManageRoles = user?.adminRole === "SUPER_ADMIN";

  return (
    <>
      <input aria-label="Filter accounts" placeholder="Filter by email…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} w-full bg-surface`} />
      {patch.isError ? <p role="alert" className="t-body text-mall">{patch.error.message}</p> : null}
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Accounts" head={["Email", "Staff role", "Shop", "Orders", "Joined"]}>
          {list.data.items.map((u) => (
            <tr key={u.id}>
              <td className="px-2">{u.email}</td>
              <td className="px-2">
                <select
                  aria-label={`staff role for ${u.email}`}
                  value={u.adminRole ?? ""}
                  disabled={!canManageRoles || u.id === user?.id}
                  onChange={(e) => {
                    const role = e.target.value as AdminRole | "";
                    const label = role ? ROLE_LABELS[role] : "no staff access";
                    if (!window.confirm(`Give ${u.email} ${label}?`)) return;
                    patch.mutate({ id: u.id, body: role ? { isAdmin: true, role } : { isAdmin: false } });
                  }}
                  className="rounded-badge border border-hairline bg-surface px-1.5 py-1 disabled:opacity-60"
                >
                  <option value="">No access</option>
                  {ADMIN_ROLES.map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
                </select>
              </td>
              <td className="px-2">{u.shop ?? "—"}</td>
              <td className="px-2 tabular-nums">{u.orders}</td>
              <td className="t-meta px-2 text-ink-600">{new Date(u.createdAt).toLocaleDateString()}</td>
            </tr>
          ))}
        </Table>
      ) : <div className="skeleton h-32 rounded-card" aria-hidden="true" />}
      <Pager data={list.data} noun="accounts" onPage={list.setPage} />
      {!canManageRoles ? <p className="t-meta text-ink-600">Only a super admin can change staff roles.</p> : null}
    </>
  );
}
