import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { StorefrontPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useCurrency } from "../../providers/CurrencyProvider";
import { Icon } from "../../components/ui/Icon";
import { ProductShelf } from "../../components/ui/ProductShelf";
import { ErrorCard, Section } from "../../components/ui/States";

/** Discovery cards, brand links and product shelves, all from products on sale. */
export function Storefront() {
  const { currency } = useCurrency();
  const q = useQuery({ queryKey: ["storefront", currency], queryFn: () => api<StorefrontPayload>("/storefront") });
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load the collections." />;
  const d = q.data;
  if (!d) return <div className="mb-2" aria-hidden="true"><div className="skeleton h-[240px]" /></div>;
  return (
    <>
      {d.cards.length > 0 ? (
        <section aria-label="Shop by collection" className="mb-2 grid gap-2 px-2 sm:grid-cols-2 lg:grid-cols-4 lg:gap-3 lg:px-4">
          {d.cards.map((c) => (
            <Link key={c.key} to={c.to} data-testid="discovery-card" className="group flex flex-col gap-3 rounded-card bg-surface p-4 transition-shadow hover:shadow-lg">
              <h2 className="t-title">{c.title}</h2>
              <span className="grid grid-cols-2 gap-2">
                {c.tiles.map((t) => (
                  <img key={t.slug} src={t.imageUrl} alt={t.title} loading="lazy" className="aspect-square w-full rounded-badge bg-surface-alt object-cover" />
                ))}
              </span>
              <span className="t-meta mt-auto flex items-center gap-1 font-semibold text-pink">
                Shop now<Icon name="chevron" size={14} className="transition-transform group-hover:translate-x-1" />
              </span>
            </Link>
          ))}
        </section>
      ) : null}
      {d.shelves.map((s) => (
        <Section key={s.key}><ProductShelf title={s.title} items={s.items} seeAllTo={s.to} /></Section>
      ))}
      {d.brands.length > 0 ? (
        <Section className="p-3 lg:px-4">
          <h2 className="t-title mb-2">Brands</h2>
          <ul className="flex flex-wrap gap-2">
            {d.brands.map((b) => (
              <li key={b.name}><Link to={`/search?brand=${encodeURIComponent(b.name)}`} className="t-body inline-block rounded-pill border border-hairline px-3 py-1">{b.name} <span className="text-ink-600">({b.products})</span></Link></li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
