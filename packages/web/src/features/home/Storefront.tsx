import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { StorefrontPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { noPhoto } from "../../lib/imageFallback";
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
        <section aria-label="Shop by collection" className="mb-2 grid gap-2.5 px-2 sm:grid-cols-2 lg:px-4 xl:grid-cols-4">
          {d.cards.map((c) => (
            <article key={c.key} data-testid="discovery-card" className="rounded-2xl border border-hairline bg-surface px-3.5 pb-5 pt-4">
              <h2>
                <Link to={c.to} className="group flex items-center justify-between gap-2">
                  <span className="text-xl font-extrabold leading-tight tracking-tight text-ink-900">{c.title}</span>
                  <Icon name="chevron" size={22} className="shrink-0 transition-transform group-hover:translate-x-1" />
                </Link>
              </h2>
              <ul className="mt-3 grid grid-cols-2 gap-x-2.5 gap-y-6">
                {c.tiles.map((t) => (
                  <li key={t.label}>
                    <Link to={t.to} className="group block">
                      <span className="block aspect-square overflow-hidden bg-surface-alt">
                        <img src={t.imageUrl} alt={t.title} loading="lazy" onError={noPhoto} className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
                      </span>
                      <span className="t-body mt-2 block text-ink-900 group-hover:underline">{t.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </article>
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
