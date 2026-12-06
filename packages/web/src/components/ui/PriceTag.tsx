import type { Money } from "@lazaada/shared";

/** Prints a server-formatted Money. No arithmetic, ever. */
export function PriceTag({
  price,
  compareAt,
  discountPct,
  accent = "pink",
  size = "price",
}: {
  price: Money;
  compareAt?: Money | null;
  discountPct?: number | null;
  accent?: "pink" | "mall";
  size?: "price" | "body";
}) {
  const color = accent === "mall" ? "text-mall" : "text-pink";
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5">
      <span className={`${size === "price" ? "t-price" : "t-body font-semibold"} ${color}`} data-testid="price">
        {price.formatted}
      </span>
      {compareAt ? <span className="t-meta text-ink-400 line-through">{compareAt.formatted}</span> : null}
      {discountPct ? (
        <span className={`t-badge rounded-badge px-1 py-0.5 ${accent === "mall" ? "bg-mall/10 text-mall" : "bg-pink-soft text-pink"}`}>
          -{discountPct}%
        </span>
      ) : null}
    </div>
  );
}
