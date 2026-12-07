import { useState } from "react";
import type { AdminUser } from "@lazaada/shared";
import { ErrorCard } from "../../components/ui/States";
import { useAuth } from "../../providers/AuthProvider";
import { Table, inputCls } from "./cells";
import { useAdminList, useAdminMutations } from "./hooks";

export function AdminUsers() {
  const { user } = useAuth();
  const [q, setQ] = useState("");
  const list = useAdminList<AdminUser>("users", q ? `?q=${encodeURIComponent(q)}` : "");
  const { patch } = useAdminMutations("users");
  return (
    <>
      <input aria-label="Filter accounts" placeholder="Filter by email…" value={q} onChange={(e) => setQ(e.target.value)} className={`${inputCls} w-full bg-surface`} />
      {patch.isError ? <p role="alert" className="t-body text-mall">{patch.error.message}</p> : null}
      {list.isError ? <ErrorCard onRetry={() => void list.refetch()} /> : null}
      {list.data ? (
        <Table caption="Accounts" head={["Email", "Admin", "Shop", "Orders", "Joined"]}>
          {list.data.items.map((u) => (
            <tr key={u.id}>
              <td className="px-2">{u.email}</td>
              <td className="px-2">
                <input type="checkbox" aria-label={`admin rights for ${u.email}`} checked={u.isAdmin} disabled={u.id === user?.id}
                  onChange={(e) => {
                    const isAdmin = e.target.checked;
                    if (window.confirm(`${isAdmin ? "Give" : "Remove"} admin rights ${isAdmin ? "to" : "from"} ${u.email}?`)) patch.mutate({ id: u.id, body: { isAdmin } });
                  }}
                  className="h-4 w-4 accent-[var(--brand-pink)]" />
              </td>
              <td className="px-2">{u.shop ?? "—"}</td>
              <td className="px-2 tabular-nums">{u.orders}</td>
              <td className="t-meta px-2 text-ink-600">{new Date(u.createdAt).toLocaleDateString()}</td>
            </tr>
          ))}
        </Table>
      ) : <div className="skeleton h-32 rounded-card" aria-hidden="true" />}
    </>
  );
}
