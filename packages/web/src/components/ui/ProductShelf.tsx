import { Link } from "react-router";
import type { ProductCard } from "@lazaada/shared";
import { AddToCartButton } from "./AddToCartButton";
import { HorizontalRail, RailItem } from "./HorizontalRail";
import { PriceTag } from "./PriceTag";
import { WishlistButton } from "./WishlistButton";

/** One horizontal row of real products. It renders nothing when there are none. */
export function ProductShelf({ title, items, seeAllTo }: { title: string; items: ProductCard[]; seeAllTo?: string }) {
  if (items.length === 0) return null;
  return (
    <HorizontalRail title={title} wrap={false} {...(seeAllTo ? { seeAllTo } : {})}>
      {items.map((p) => (
        <RailItem key={p.id} className="relative w-28 lg:w-40">
          <Link to={`/p/${p.slug}`} className="block" data-testid="shelf-item">
            <img src={p.imageUrl ?? undefined} alt="" loading="lazy" className="aspect-square w-full rounded-card bg-surface-alt object-cover" />
            <span className="t-meta line-clamp-2 min-h-[2.4em] text-ink-900">{p.title}</span>
            <PriceTag price={p.price} compareAt={p.compareAt} discountPct={p.discountPct} />
          </Link>
          <WishlistButton productId={p.id} title={p.title} size="sm" className="absolute left-1 top-1" />
          <AddToCartButton productId={p.id} title={p.title} size="sm" className="right-1 top-1" />
        </RailItem>
      ))}
    </HorizontalRail>
  );
}
