import { Icon } from "./Icon";

export function RatingStars({ rating, sold }: { rating: number; sold?: number }) {
  return (
    <div className="t-meta flex items-center gap-1 text-ink-600">
      <Icon name="star" size={12} filled className="text-accent-yellow" />
      <span>{rating.toFixed(1)}</span>
      {sold !== undefined ? <span>· {sold >= 1000 ? `${(sold / 1000).toFixed(1)}k` : sold} sold</span> : null}
    </div>
  );
}
