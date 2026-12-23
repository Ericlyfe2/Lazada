import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PayoutOwed, PayoutView } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Table, useShortList } from "./cells";
import { useCan } from "./hooks";

export function AdminPayouts() {
  const qc = useQueryClient();
  const mayManage = useCan("payouts:manage");
  const list = useQuery({ queryKey: ["admin", "payouts"], queryFn: () => api<{ items: PayoutOwed[]; history: PayoutView[] }>("/admin/payouts") });
  const record = useMutation({
    mutationFn: (body: { sellerId: string; amount: string; reference: string }) => api("/admin/payouts", { method: "POST", body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  const history = useShortList(list.data?.history ?? [], 10, "payouts");
  const pay = (row: PayoutOwed) => {
    const reference = window.prompt(`Send $${row.owed} to ${row.seller}, then enter the transfer reference`);
    if (reference?.trim()) record.mutate({ sellerId: row.sellerId, amount: row.owed, reference });
  };

  if (list.isError) return <ErrorCard onRetry={() => void list.refetch()} />;
  if (!list.data) return <div className="skeleton h-32 rounded-card" aria-hidden="true" />;
  return (
    <>
      {record.isError ? <p role="alert" className="t-body text-mall">{record.error.message}</p> : null}
      {list.data.items.length === 0 ? <p className="t-body p-3 text-center text-ink-600">No shop is owed anything.</p> : (
        <Table caption="Owed to shops" head={["Shop", "Owed USD", "Waiting USD", ""]}>
          {list.data.items.map((r) => (
            <tr key={r.sellerId}>
              <td className="px-2">{r.seller}</td>
              <td className="px-2 tabular-nums">{r.owed}</td>
              <td className="px-2 tabular-nums text-ink-600">{r.waiting}</td>
              <td className="px-2">
                {mayManage && Number(r.owed) > 0 ? <button type="button" disabled={record.isPending} onClick={() => pay(r)} className="font-semibold text-pink underline">Record payout</button> : null}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {list.data.history.length ? (
        <Table caption="Past payouts" head={["Date", "Shop", "Amount USD", "Reference"]}>
          {history.shown.map((p) => (
            <tr key={p.id}>
              <td className="px-2">{new Date(p.createdAt).toLocaleDateString()}</td>
              <td className="px-2">{p.seller}</td>
              <td className="px-2 tabular-nums">{p.amount}</td>
              <td className="px-2">{p.reference}</td>
            </tr>
          ))}
        </Table>
      ) : null}
      {history.more}
    </>
  );
}
