import { useQuery } from "@tanstack/react-query";
import { ROLE_LABELS, type AdminActivityEntry, type AdminRole } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Table, useShortList } from "./cells";

const outcome = (status: number | null) => (status === null ? "Not confirmed" : status < 400 ? "Done" : "Refused");

export function AdminActivity() {
  const list = useQuery({ queryKey: ["admin", "activity"], queryFn: () => api<{ items: AdminActivityEntry[] }>("/admin/activity"), staleTime: 0 });
  if (list.isError) return <ErrorCard onRetry={() => void list.refetch()} />;
  if (!list.data) return <div className="skeleton h-32 rounded-card" aria-hidden="true" />;
  if (list.data.items.length === 0) return <p className="t-body p-3 text-center text-ink-600">No admin changes recorded yet.</p>;
  return <History caption="Latest admin changes" items={list.data.items} />;
}

const sent = (value: unknown) => (value ? JSON.stringify(value) : "");

export function History({ caption, items }: { caption: string; items: AdminActivityEntry[] }) {
  const list = useShortList(items, 15, "changes");
  return (
    <>
    <Table caption={caption} head={["When", "Admin", "Action", "Before", "Sent", "Result"]}>
      {list.shown.map((e) => (
        <tr key={e.id}>
          <td className="px-2">{new Date(e.at).toLocaleString()}</td>
          <td className="px-2">{e.admin}{e.role ? <span className="t-meta block text-ink-600">{ROLE_LABELS[e.role as AdminRole] ?? e.role}</span> : null}</td>
          <td className="px-2">{e.action}</td>
          <td className="px-2 break-all text-ink-600">{sent(e.before)}</td>
          <td className="px-2 break-all text-ink-600">{sent(e.changes)}</td>
          <td className="px-2">{outcome(e.status)}</td>
        </tr>
      ))}
    </Table>
    {list.more}
    </>
  );
}
