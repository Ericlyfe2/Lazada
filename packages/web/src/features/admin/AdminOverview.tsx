import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "react-router";
import { can, type AdminPermission } from "@lazaada/shared";
import { useAuth } from "../../providers/AuthProvider";
import type { AdminOverview as Overview } from "@lazaada/shared";
import { api } from "../../lib/api";
import { ErrorCard } from "../../components/ui/States";
import { Icon, type IconName } from "../../components/ui/Icon";

type Figure = [label: string, value: string | number, to: string];
type Task = [label: string, value: string | number, to: string, icon: IconName];

const WHAT: [method: string, path: RegExp, words: string][] = [
  ["POST", /^\/payouts/, "Recorded a payout"],
  ["PATCH", /^\/orders\/[^/]+\/payment/, "Recorded a payment"],
  ["POST", /^\/orders\/[^/]+\/refunds/, "Recorded a refund"],
  ["PATCH", /^\/shipments/, "Updated a shipment"],
  ["PUT", /^\/shipments/, "Assigned a delivery"],
  ["POST", /^\/deliveries/, "Updated a delivery"],
  ["POST", /^\/couriers/, "Added a delivery person"],
  ["PATCH", /^\/couriers/, "Changed a delivery person"],
  ["PUT", /^\/commission/, "Changed commission"],
  ["POST", /^\/products/, "Added a product"],
  ["PATCH", /^\/products/, "Edited a product"],
  ["POST", /^\/sellers/, "Added a shop"],
  ["PATCH", /^\/sellers/, "Updated a shop"],
  ["POST", /^\/categories/, "Added a category"],
  ["PATCH", /^\/categories/, "Edited a category"],
  ["DELETE", /^\/categories/, "Removed a category"],
  ["PATCH", /^\/users/, "Changed staff access"],
  ["POST", /^\/fx-rates/, "Added an exchange rate"],
];
/** "PATCH /products/<id>" in the words an admin would use. */
const describe = (action: string): string => {
  const [method, path = ""] = action.split(" ");
  return WHAT.find(([m, p]) => m === method && p.test(path))?.[2] ?? action;
};

const NEEDS: Record<string, AdminPermission> = {
  orders: "orders:view", sellers: "shops:view", products: "products:view", users: "customers:view",
  payments: "payments:view", finance: "finance:view", payouts: "payouts:view",
};
/** A figure the role may see but not open stays on the page as plain text. */
function Tile({ section, className, children }: { section: string; className: string; children: LinkProps["children"] }) {
  const { user } = useAuth();
  const needs = NEEDS[section];
  return needs && !can(user?.adminRole, needs)
    ? <div className={className.replace(/admin-lift|hover:\S+/g, "")}>{children}</div>
    : <Link to={`/admin/${section}`} className={className}>{children}</Link>;
}

const Panel = ({ title, children, order }: { title: string; children: React.ReactNode; order: number }) => (
  <section className="admin-rise rounded-card bg-surface p-4" style={{ animationDelay: `${order * 90}ms` }}>
    <h2 className="t-title mb-3">{title}</h2>
    {children}
  </section>
);

export function AdminOverview() {
  const q = useQuery({ queryKey: ["admin", "overview"], queryFn: () => api<Overview>("/admin/overview") });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} />;
  if (!q.data) {
    return (
      <div className="space-y-3" aria-hidden="true">
        <div className="skeleton h-40 rounded-card" />
        <div className="skeleton h-28 rounded-card" />
      </div>
    );
  }
  const d = q.data;
  const m = d.money;
  const waiting: Task[] = [
    ["Orders to send", d.orders["PROCESSING"] ?? 0, "orders", "truck"],
    ["Shops waiting", d.pendingSellers, "sellers", "mall"],
    ["Low stock (5 or less)", d.lowStock, "products", "box"],
    ...(m ? [["To refund", `$${m.toRefund}`, "orders", "wallet"] satisfies Task] : []),
  ];
  const money: Figure[] = m
    ? [
        ["Provider verified", `$${m.verified}`, "payments"],
        ["Sales delivered and paid", `$${m.sales}`, "finance"],
        ["Commission earned", `$${m.commission}`, "finance"],
        ["Owed to shops", `$${m.owedToShops}`, "payouts"],
        ["Refunded", `$${m.refunded}`, "finance"],
      ]
    : [];
  const market: Figure[] = [
    ["Orders on the way", d.orders["SHIPPED"] ?? 0, "orders"],
    ["Orders delivered", d.orders["DELIVERED"] ?? 0, "orders"],
    ["Approved shops", d.approvedShops, "sellers"],
    ["Active products", d.products, "products"],
    ["Accounts", d.users, "users"],
  ];

  return (
    <div className="space-y-3">
      {m ? (
        <section className="admin-rise admin-money overflow-hidden rounded-card text-white">
          <Tile section="payments" className="block p-5 pb-3">
            <p className="t-body text-white/85">Payments recorded</p>
            <p className="text-4xl font-bold tabular-nums md:text-5xl">${m.collected}</p>
          </Tile>
          <ul className="grid grid-cols-2 gap-px bg-white/15 sm:grid-cols-3 lg:grid-cols-5">
            {money.map(([label, value, to]) => (
              <li key={label} className="bg-black/20 last:col-span-2 sm:last:col-span-1">
                <Tile section={to} className="block h-full px-4 py-3 transition-colors hover:bg-white/10">
                  <p className="t-meta text-white/80">{label}</p>
                  <p className="t-title tabular-nums">{value}</p>
                </Tile>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Panel title="Needs your attention" order={1}>
        <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {waiting.map(([label, value, to, icon]) => (
            <li key={label}>
              <Tile section={to} className="admin-lift flex h-full items-start gap-3 rounded-card border border-hairline p-3">
                <span className="rounded-full bg-pink-soft p-2 text-pink" aria-hidden="true"><Icon name={icon} size={18} /></span>
                <span>
                  <span className={`block whitespace-nowrap tabular-nums ${typeof value === "string" ? "t-title" : "t-display"}`}>{value}</span>
                  <span className="t-meta block text-ink-600">{label}</span>
                </span>
              </Tile>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Marketplace" order={2}>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {market.map(([label, value, to]) => (
            <li key={label}>
              <Tile section={to} className="admin-lift block rounded-card p-2">
                <p className="t-display tabular-nums">{value}</p>
                <p className="t-meta text-ink-600">{label}</p>
              </Tile>
            </li>
          ))}
        </ul>
      </Panel>

      {d.activity ? (
        <Panel title="Recent changes" order={3}>
          {d.activity.length === 0 ? <p className="t-body text-ink-600">None yet.</p> : (
            <ul className="divide-y divide-hairline">
              {d.activity.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                  <span className="min-w-0">
                    <span className="t-body font-semibold">{describe(a.action)}</span>
                    {(a.status ?? 0) >= 400 ? <span className="t-badge ml-2 rounded-badge bg-pink-soft px-1.5 py-0.5 text-mall">Refused</span> : null}
                    <span className="t-meta block truncate text-ink-600">{a.admin}</span>
                  </span>
                  <time className="t-meta text-ink-600" dateTime={a.at}>{new Date(a.at).toLocaleString()}</time>
                </li>
              ))}
            </ul>
          )}
          <Link to="/admin/activity" className="t-body mt-2 inline-block font-semibold text-pink underline">All activity</Link>
        </Panel>
      ) : null}
    </div>
  );
}
