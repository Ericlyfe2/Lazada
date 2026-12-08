import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { AdminOverview as Overview } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";

export function AdminOverview() {
  const q = useQuery({ queryKey: ["admin", "overview"], queryFn: () => api<Overview>("/admin/overview") });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="skeleton h-40 rounded-card" aria-hidden="true" />;
  const d = q.data;
  const tiles: [label: string, value: string | number, to: string][] = [
    ["Orders to send", d.orders["PROCESSING"] ?? 0, "orders"],
    ["Orders on the way", d.orders["SHIPPED"] ?? 0, "orders"],
    ["Orders delivered", d.orders["DELIVERED"] ?? 0, "orders"],
    ["Shops waiting", d.pendingSellers, "sellers"],
    ["Approved shops", d.approvedShops, "sellers"],
    ["Low stock (5 or less)", d.lowStock, "products"],
    ["Active products", d.products, "products"],
    ["Accounts", d.users, "users"],
  ];
  const m = d.money;
  if (m) {
    tiles.unshift(
      ["Sales delivered and paid", `GH₵ ${m.sales}`, "finance"],
      ["Payments recorded", `GH₵ ${m.collected}`, "payments"],
      ["Provider verified", `GH₵ ${m.verified}`, "payments"],
      ["Commission earned", `GH₵ ${m.commission}`, "finance"],
      ["Owed to shops", `GH₵ ${m.owedToShops}`, "payouts"],
      ["To refund", `GH₵ ${m.toRefund}`, "orders"],
      ["Refunded", `GH₵ ${m.refunded}`, "finance"],
    );
  }
  return (
    <div className="space-y-3">
    <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {tiles.map(([label, value, to]) => (
        <li key={label}>
          <Link to={`/admin/${to}`} className="block rounded-card bg-surface p-3">
            <p className="t-meta text-ink-600">{label}</p>
            <p className="t-display tabular-nums">{value}</p>
          </Link>
        </li>
      ))}
    </ul>
      {d.activity ? (
        <section className="rounded-card bg-surface p-3">
          <h2 className="font-semibold">Recent changes</h2>
          {d.activity.length === 0 ? <p className="t-meta text-ink-600">None yet.</p> : (
            <ul className="t-meta">
              {d.activity.map((a) => <li key={a.id}>{new Date(a.at).toLocaleString()} · {a.admin} · {a.action}{(a.status ?? 0) >= 400 ? " (refused)" : ""}</li>)}
            </ul>
          )}
          <Link to="/admin/activity" className="t-meta font-semibold text-pink underline">All activity</Link>
        </section>
      ) : null}
    </div>
  );
}
