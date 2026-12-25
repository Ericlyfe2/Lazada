import { Link } from "react-router";
import type { ProductCard as Card } from "@lazaada/shared";
import { noPhoto } from "../../lib/imageFallback";
import { AddToCartButton } from "./AddToCartButton";
import { BadgeRibbon } from "./BadgeRibbon";
import { PriceTag } from "./PriceTag";
import { RatingStars } from "./RatingStars";
import { WishlistButton } from "./WishlistButton";

export function ProductCard({ product, variant = "feed", priority = "none", showShop = false }: { product: Card; variant?: "feed" | "mall"; priority?: "high" | "eager" | "none"; showShop?: boolean }) {
  const accent = variant === "mall" ? "mall" : "pink";
  return (
    <article className="relative mb-2 break-inside-avoid overflow-hidden rounded-card bg-surface transition-shadow duration-200 hover:shadow-lg lg:mb-3" data-testid="product-card">
      <Link to={`/p/${product.slug}`} className="block">
        <div className="relative aspect-square w-full bg-surface-alt">
          {product.imageUrl ? <img
              src={product.imageUrl}
              onError={noPhoto}
              alt=""
              width={360}
              height={360}
              decoding="async"
              loading={priority === "none" ? "lazy" : "eager"}
              {...(priority === "high" ? { fetchPriority: "high" as const } : {})}
              className="h-full w-full object-cover"
            /> : null}
          <BadgeRibbon freeShipping={product.freeShipping} />
        </div>
        <div className="space-y-1 p-2">
          <h3 className="t-body line-clamp-2 text-ink-900">
            {product.seller.isMall ? <span className="t-badge mr-1 rounded-badge bg-mall px-1 py-0.5 align-middle text-white">LazMall</span> : null}
            {product.title}
          </h3>
          <PriceTag price={product.price} compareAt={product.compareAt} discountPct={product.discountPct} accent={accent} />
          {showShop ? <p className="t-meta truncate text-ink-600">Sold by {product.seller.name}</p> : null}
          <p className="t-meta text-ink-600">Shipped from {product.seller.city}</p>
          <RatingStars rating={product.rating} sold={product.soldCount} />
        </div>
      </Link>
      <WishlistButton productId={product.id} title={product.title} className="absolute right-1.5 top-1.5" />
      <AddToCartButton productId={product.id} title={product.title} tone={accent} className="bottom-2 right-2" />
    </article>
  );
}
