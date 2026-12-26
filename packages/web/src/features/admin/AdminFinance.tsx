import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Finance } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Table, TextCell } from "./cells";
import { useCan } from "./hooks";

export function AdminFinance() {
  const qc = useQueryClient();
  const mayManage = useCan("finance:manage");
  const q = useQuery({ queryKey: ["admin", "finance"], queryFn: () => api<Finance>("/admin/finance") });
  const rate = useMutation({
    mutationFn: (v: { path: string; percent: number | null }) => api(`/admin/commission${v.path}`, { method: "PUT", body: { percent: v.percent } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-40 rounded-card" aria-hidden="true" />;
  const { totals: t, shops, sales, commissionPercent } = q.data;
  const tiles: [string, string][] = [
    ["Recorded from customers", t.collected], ["Of which verified", t.collectedVerified], ["Commission earned", t.commissionEarned], ["Delivery fees", t.deliveryFees], ["Service fees", t.tax], ["Vouchers, paid by Lazaada", t.vouchers],
    ["Sellers' share of sales", t.sellerShare], ["Paid to sellers", t.paidOut], ["Still owed to sellers", t.outstanding], ["To refund customers", t.toRefund], ["Refunded to customers", t.refunded],
  ];
  // Accepts "12.5", "12,5" or "12.5%". An empty box on a shop means "use the platform rate".
  const save = async (path: string, value: string) => {
    const typed = value.replace(/[%\s]/g, "").replace(",", ".");
    const percent = typed === "" && path ? null : Number(typed || "NaN");
    if (percent !== null && !(percent >= 0 && percent <= 50 && /^\d*\.?\d{0,2}$/.test(typed))) {
      throw new Error("Enter a rate between 0 and 50, with up to two decimals.");
    }
    return rate.mutateAsync({ path, percent });
  };
  return (
    <>
      <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map(([label, value]) => (
          <li key={label} className="rounded-card bg-surface p-3">
            <p className="t-meta text-ink-600">{label}</p>
            <p className="t-title tabular-nums">${value}</p>
          </li>
        ))}
      </ul>
      <p className="t-meta px-1 text-ink-600">Payments marked paid by hand are not verified. Check them against your bank or processor statement.</p>
      <fieldset disabled={!mayManage} className="min-w-0 space-y-3">
      <div className="t-body flex items-center gap-2 rounded-card bg-surface p-3">
        <span>Platform commission %</span>
        <div className="w-24"><TextCell mono label="platform commission" value={String(commissionPercent)} onSave={(v) => save("", v)} /></div>
        <span className="t-meta text-ink-600">Applies to new orders only.</span>
      </div>
      {shops.length ? (
        <Table caption="Shops" head={["Shop", "Own rate %", "Owed USD", "Waiting USD", "Paid USD"]}>
          {shops.map((s) => (
            <tr key={s.sellerId}>
              <td className="px-2">{s.seller}</td>
              <td className="w-28"><TextCell mono label={`commission of ${s.seller}`} placeholder="platform" value={s.ownPercent === null ? "" : String(s.ownPercent)} onSave={(v) => save(`/sellers/${s.sellerId}`, v)} /></td>
              <td className="px-2 tabular-nums">{s.outstanding}</td>
              <td className="px-2 tabular-nums">{s.waiting}</td>
              <td className="px-2 tabular-nums">{s.paidOut}</td>
            </tr>
          ))}
        </Table>
      ) : null}
      </fieldset>
      {sales.length ? (
        <Table caption="Successful sales" head={["Date", "Shop", "Items USD", "Commission USD", "Seller USD", "Payment"]}>
          {sales.map((s) => (
            <tr key={s.shipmentId}>
              <td className="px-2">{new Date(s.placedAt).toLocaleDateString()}</td>
              <td className="px-2">{s.seller}</td>
              <td className="px-2 tabular-nums">{s.items}</td>
              <td className="px-2 tabular-nums">{s.commission} ({s.commissionPercent}%)</td>
              <td className="px-2 tabular-nums">{s.sellerShare}</td>
              <td className="px-2">{s.verified ? "verified" : "unverified"}</td>
            </tr>
          ))}
        </Table>
      ) : <p className="t-body p-3 text-center text-ink-600">No successful sales yet.</p>}
    </>
  );
}
