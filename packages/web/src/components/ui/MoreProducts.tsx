import { useFeed } from "../../lib/hooks";
import { Link } from "react-router";
import { Icon } from "./Icon";
import { ProductCard } from "./ProductCard";
import { ErrorCard, SkeletonCard } from "./States";

const SHOWN = 10;

/**
 * The shop's best sellers, at the foot of a customer's own pages. They are the same for everyone, so they say so: nothing
 * here was saved, ordered or looked at by this customer. `exclude` leaves out what the page above already shows.
 */
export function MoreProducts({ exclude = [] }: { exclude?: string[] }) {
  const q = useFeed({ sort: "sold", limit: "40" }); // enough left over once the page's own products are taken out
  const items = (q.data?.pages[0]?.items ?? []).filter((p) => !exclude.includes(p.id)).slice(0, SHOWN);
  if (q.data && items.length === 0) return null;
  return (
    <section className="mt-4 border-t border-hairline pb-16 pt-4" aria-labelledby="best-sellers" data-testid="best-sellers">
      <div className="flex items-end justify-between px-3 pb-2 lg:px-4">
        <div>
          <h2 id="best-sellers" className="t-title">Best sellers in the shop</h2>
          <p className="t-meta text-ink-600">Suggested to every shopper, not picked from your account.</p>
        </div>
        <Link to="/search?sort=sold" className="t-meta flex shrink-0 items-center font-semibold text-pink">See all<Icon name="chevron" size={14} /></Link>
      </div>
      {q.isError ? <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load the best sellers." /> : null}
      {/* rows, so the last one is never left ragged: two of four on a tablet, two of five on a wide screen */}
      <div className="grid grid-cols-2 gap-x-2 px-2 md:grid-cols-4 lg:grid-cols-5 lg:gap-x-3 lg:px-4 md:max-lg:[&>*:nth-child(n+9)]:hidden">
        {q.isPending ? Array.from({ length: 4 }, (_, i) => <SkeletonCard key={i} />) : items.map((p) => <ProductCard key={p.id} product={p} />)}
      </div>
    </section>
  );
}
