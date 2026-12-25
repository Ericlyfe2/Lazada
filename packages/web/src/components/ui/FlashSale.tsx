import { Link } from "react-router";
import type { ProductCard } from "@lazaada/shared";
import { AddToCartButton } from "./AddToCartButton";
import { CountdownTimer } from "./CountdownTimer";
import { HorizontalRail, RailItem } from "./HorizontalRail";
import { Icon } from "./Icon";
import { PriceTag } from "./PriceTag";
import { WishlistButton } from "./WishlistButton";

/**
 * The home page's time-boxed deals row: a bold banner with a live countdown and the discounted products.
 * Renders nothing until there are at least two items, so it is never an empty strip.
 */
export function FlashSale({ endsAt, serverNow, items }: { endsAt: string; serverNow: string; items: ProductCard[] }) {
  if (items.length < 2) return null;
  return (
    <section id="flash-sale" aria-label="Flash sale" className="mb-2 scroll-mt-28 px-2 lg:px-4">
      <div className="overflow-hidden rounded-card" style={{ background: "linear-gradient(135deg,#d7263d,#f46036)" }}>
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-white">
          <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
            <Icon name="gift" size={20} /> Flash Sale
          </h2>
          <div className="flex items-center gap-2">
            <span className="t-meta hidden font-semibold sm:inline">Ends in</span>
            <CountdownTimer endsAt={endsAt} serverNow={serverNow} />
          </div>
          <Link to="/search?deals=true" className="t-meta flex shrink-0 items-center font-semibold text-white/95">
            See all<Icon name="chevron" size={14} />
          </Link>
        </div>
        <div className="bg-surface pt-1">
          <HorizontalRail wrap={false}>
            {items.map((p) => (
              <RailItem key={p.id} className="relative w-28 lg:w-40">
                <Link to={`/p/${p.slug}`} className="block" data-testid="flash-item">
                  <img src={p.imageUrl ?? undefined} alt="" loading="lazy" className="aspect-square w-full rounded-card bg-surface-alt object-cover" />
                  <span className="t-meta line-clamp-2 min-h-[2.4em] text-ink-900">{p.title}</span>
                  <PriceTag price={p.price} compareAt={p.compareAt} discountPct={p.discountPct} />
                </Link>
                <WishlistButton productId={p.id} title={p.title} size="sm" className="absolute left-1 top-1" />
                <AddToCartButton productId={p.id} title={p.title} size="sm" className="right-1 top-1" />
              </RailItem>
            ))}
          </HorizontalRail>
        </div>
      </div>
    </section>
  );
}
