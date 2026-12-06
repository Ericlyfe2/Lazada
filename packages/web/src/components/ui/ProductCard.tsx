import { Link } from "react-router";
import type { ProductCard as Card } from "@lazaada/shared";
import { useAddToCart } from "../../lib/hooks";
import { BadgeRibbon } from "./BadgeRibbon";
import { Icon } from "./Icon";
import { PriceTag } from "./PriceTag";
import { RatingStars } from "./RatingStars";

export function ProductCard({ product, variant = "feed", priority = "none" }: { product: Card; variant?: "feed" | "mall"; priority?: "high" | "eager" | "none" }) {
  const add = useAddToCart();
  const accent = variant === "mall" ? "mall" : "pink";
  return (
    <article className="relative mb-2 break-inside-avoid overflow-hidden rounded-card bg-surface" data-testid="product-card">
      <Link to={`/p/${product.slug}`} className="block">
        <div className="relative aspect-square w-full bg-surface-alt">
          {product.imageUrl ? <img
              src={product.imageUrl}
              alt=""
              width={360}
              height={360}
              decoding="async"
              loading={priority === "none" ? "lazy" : "eager"}
              {...(priority === "high" ? { fetchPriority: "high" as const } : {})}
              className="h-full w-full object-cover"
            /> : null}
          <BadgeRibbon freeShipping={product.freeShipping} coin={product.coinEligible} />
        </div>
        <div className="space-y-1 p-2">
          <h3 className="t-body line-clamp-2 text-ink-900">
            {product.seller.isMall ? <span className="t-badge mr-1 rounded-badge bg-mall px-1 py-0.5 align-middle text-white">LazMall</span> : null}
            {product.title}
          </h3>
          {variant === "mall" && product.coinSavings ? (
            <p className="t-meta text-accent-orange">Coins save {product.coinSavings.formatted}</p>
          ) : null}
          <PriceTag price={product.price} compareAt={product.compareAt} discountPct={product.discountPct} accent={accent} />
          <p className="t-meta text-ink-600">Shipped from {product.seller.city}</p>
          <RatingStars rating={product.rating} sold={product.soldCount} />
        </div>
      </Link>
      {variant === "mall" ? (
        <button
          type="button"
          aria-label={`Add ${product.title} to cart`}
          onClick={() => add.mutate({ productId: product.id })}
          className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-badge bg-mall text-white"
        >
          <Icon name={add.isSuccess ? "check" : "plus"} size={16} />
        </button>
      ) : null}
    </article>
  );
}
