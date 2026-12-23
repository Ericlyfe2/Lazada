import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import type { CategoryNode } from "@lazaada/shared";
import { api } from "../../lib/api";
import { EmptyState, ErrorCard } from "../../components/ui/States";

/** Only categories with something to buy, in the shop's own order. */
export function shoppable(categories: CategoryNode[]): CategoryNode[] {
  return categories.filter((c) => c.productCount > 0).map((c) => ({ ...c, children: shoppable(c.children) }));
}

const items = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "item" : "items"}`;

/** Every category on one page, so a shopper can go straight to, say, kitchen things instead of scrolling the home page. */
export function CategoriesPage() {
  // same query key as the page bar and search, so the list is shared and fetched once
  const q = useQuery({ queryKey: ["categories"], queryFn: () => api<{ categories: CategoryNode[] }>("/categories") });
  const list = q.data ? shoppable(q.data.categories) : [];
  return (
    <div className="px-3 pb-6 pt-3">
      <h1 className="t-display mb-3">Categories</h1>
      {q.isError ? <ErrorCard message="Could not load the categories." onRetry={() => void q.refetch()} /> : null}
      {q.isPending ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4" aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton h-40 rounded-card" />)}
        </div>
      ) : null}
      {q.data && list.length === 0 ? <EmptyState title="Nothing is on sale right now." action={{ label: "Go home", to: "/" }} /> : null}
      {list.length > 0 ? (
        <ul aria-label="Categories" className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
          {list.map((c) => (
            <li key={c.id} className="overflow-hidden rounded-card border border-hairline bg-surface transition-shadow hover:shadow-md">
              <Link to={`/c/${c.slug}`} className="block">
                <span className="block aspect-[4/3] bg-surface-alt">
                  {c.iconUrl ? <img src={c.iconUrl} alt="" loading="lazy" className="h-full w-full object-cover" /> : null}
                </span>
                <span className="block px-3 py-2">
                  <span className="t-body block font-semibold text-ink-900">{c.name}</span>
                  <span className="t-meta block text-ink-600">{items(c.productCount)}</span>
                </span>
              </Link>
              {c.children.length > 0 ? (
                <ul aria-label={`${c.name} sections`} className="flex flex-wrap gap-1 px-3 pb-3">
                  {c.children.map((k) => (
                    <li key={k.id}><Link to={`/c/${k.slug}`} className="t-meta block rounded-pill border border-hairline px-2 py-0.5 text-ink-600">{k.name}</Link></li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
