import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import type { AdminSellerDetail as Detail } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { History } from "./AdminActivity";

export function AdminSellerDetail() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: ["admin", "seller", id], queryFn: () => api<Detail>(`/admin/sellers/${id}`), staleTime: 0 });
  const back = <Link to="/admin/sellers" className="t-body inline-block rounded-pill border border-hairline bg-surface px-4 py-1.5">Back to sellers</Link>;
  if (q.isError) return <>{back}<ErrorCard message="Could not load this shop." onRetry={() => void q.refetch()} /></>;
  if (!q.data) return <div className="skeleton h-40 rounded-card" aria-hidden="true" />;
  const { shop, products, orders, commissionPercent, money, history } = q.data;
  const facts: [string, string | null][] = [
    ["Owner", shop.ownerEmail], ["Contact", shop.contactName], ["Phone", shop.phone], ["City", shop.city], ["Address", shop.address],
    ["Category", shop.category], ["Sells", shop.description], ["Returns", shop.returnPolicy], ["Applied", new Date(shop.createdAt).toLocaleDateString()],
    ["Reason for status", shop.statusReason],
  ];
  const numbers: [string, string | number][] = [
    ["Active products", products["ACTIVE"] ?? 0], ["Draft or archived", (products["DRAFT"] ?? 0) + (products["ARCHIVED"] ?? 0)], ["Orders", orders],
    ...(commissionPercent === null ? [] : [["Commission", `${commissionPercent}%`] as [string, string]]),
    ...(money ? [["Owed to shop", `GH₵ ${money.owed}`], ["Waiting on delivery or payment", `GH₵ ${money.waiting}`]] as [string, string][] : []),
  ];
  return (
    <>
      {back}
      <section className="rounded-card bg-surface p-3">
        <h2 className="t-title">{shop.name}</h2>
        <p className="t-meta text-ink-600">{shop.status.toLowerCase()}{shop.isMall ? " · LazMall" : ""}</p>
        <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {numbers.map(([label, value]) => (
            <li key={label} className="rounded-card border border-hairline p-2">
              <span className="t-title block tabular-nums">{value}</span>
              <span className="t-meta text-ink-600">{label}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="rounded-card bg-surface p-3">
        <h2 className="t-title">Details</h2>
        <dl className="t-body mt-1 divide-y divide-hairline">
          {facts.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="grid gap-1 py-1.5 sm:grid-cols-[10rem_1fr]"><dt className="text-ink-600">{k}</dt><dd className="break-words">{v}</dd></div>
          ))}
        </dl>
      </section>
      {history ? (history.length ? <History caption="Changes to this shop" items={history} /> : <p className="t-meta text-ink-600">No admin changes recorded for this shop.</p>) : null}
    </>
  );
}
