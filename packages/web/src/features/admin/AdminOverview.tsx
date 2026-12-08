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
    ["Payments recorded", `GH₵ ${d.paidTotal}`, "finance"],
    ["Shops waiting", d.pendingSellers, "sellers"],
    ["Low stock (5 or less)", d.lowStock, "products"],
    ["Active products", d.products, "products"],
    ["Accounts", d.users, "users"],
  ];
  return (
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
  );
}
