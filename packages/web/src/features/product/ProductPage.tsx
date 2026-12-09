import { MoreProducts } from "../../components/ui/MoreProducts";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProductDetail } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAddToCart } from "../../lib/hooks";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { CurrencySwitcher } from "../../components/ui/CurrencySwitcher";
import { HeroFx } from "../../components/ui/HeroFx";
import { Icon } from "../../components/ui/Icon";
import { PriceTag } from "../../components/ui/PriceTag";
import { RatingStars } from "../../components/ui/RatingStars";
import { ErrorCard, Section } from "../../components/ui/States";

export function ProductPage() {
  const { slug = "" } = useParams();
  const { currency } = useCurrency();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const add = useAddToCart();
  const [variantId, setVariantId] = useState<string | undefined>();
  const [dot, setDot] = useState(0);
  const q = useQuery({ queryKey: ["product", currency, slug], queryFn: () => api<ProductDetail>(`/products/${slug}`) });
  const p = q.data;
  const loadedSlug = p?.slug;

  useEffect(() => {
    if (!loadedSlug) return;
    const recent = (JSON.parse(localStorage.getItem("recent") ?? "[]") as string[]).filter((s) => s !== loadedSlug);
    localStorage.setItem("recent", JSON.stringify([loadedSlug, ...recent].slice(0, 12)));
  }, [loadedSlug]);

  const wish = useMutation({
    mutationFn: () => api(`/wishlist/${p?.id ?? ""}`, { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["wishlist"] }),
  });

  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load this product." />;
  if (!p) {
    return (
      <div className="space-y-2 p-2" aria-hidden="true">
        <div className="skeleton aspect-square rounded-card" /><div className="skeleton h-6 rounded" /><div className="skeleton h-6 w-1/2 rounded" />
      </div>
    );
  }

  const variant = p.variants.find((v) => v.id === (variantId ?? p.variants[0]?.id));
  const price = variant?.price ?? p.price;
  const loginNext = `/login?next=${encodeURIComponent(`/p/${p.slug}`)}`;

  return (
    <div className="pb-16">
      <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-6 lg:p-6">
      <div className="relative bg-surface lg:sticky lg:top-20 lg:col-start-1 lg:row-span-8 lg:row-start-1 lg:overflow-hidden lg:rounded-card">
        <div
          onScroll={(e) => setDot(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
          className="no-scrollbar flex snap-x snap-mandatory overflow-x-auto"
          aria-label="Product images"
        >
          {p.images.map((u, i) => (
            <img key={u} src={u} alt={i === 0 ? p.title : ""} className="aspect-square w-full shrink-0 snap-center object-cover" />
          ))}
        </div>
        <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-1" aria-hidden="true">
          {p.images.map((u, i) => <span key={u} className={`h-1.5 w-1.5 rounded-full ${i === dot ? "bg-pink" : "bg-white/70"}`} />)}
        </div>
        <button type="button" aria-label="Back" onClick={() => void navigate(-1)} className="absolute left-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/40 text-white">
          <Icon name="chevron" className="rotate-180" size={18} />
        </button>
      </div>

      <Section className="relative space-y-2 overflow-hidden bg-[image:var(--brand-pink-grad)] p-3 lg:order-1 lg:col-start-2 lg:rounded-card lg:p-5 [&>*:not(.fx-layer)]:relative">
        <HeroFx />
        <PriceTag price={price} compareAt={p.compareAt} discountPct={p.discountPct} />
        <h1 className="t-body">
          {p.seller.isMall ? <span className="t-badge mr-1 rounded-badge bg-mall px-1 py-0.5 text-white">LazMall</span> : null}{p.title}
        </h1>
        <div className="flex items-center justify-between"><RatingStars rating={p.rating} sold={p.soldCount} /><CurrencySwitcher compact /></div>
        {p.coinSavings ? <p className="t-meta text-accent-orange">Coins save {p.coinSavings.formatted}</p> : null}
        <p className="t-meta text-accent-green">{p.freeShipping ? "Free shipping" : "Shipping calculated at checkout"}</p>
      </Section>

      <Section className="p-3 lg:order-2 lg:col-start-2 lg:rounded-card lg:p-5">
        <h2 className="t-body mb-2 font-semibold">Variant</h2>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Variant">
          {p.variants.map((v) => (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={variant?.id === v.id}
              disabled={v.stock < 1}
              onClick={() => setVariantId(v.id)}
              className={`t-body rounded-pill border px-3 py-1 ${variant?.id === v.id ? "border-pink bg-pink-soft text-pink" : "border-hairline"} disabled:text-ink-400 disabled:line-through`}
            >
              {v.name} · {v.price.formatted}
            </button>
          ))}
        </div>
      </Section>

      <Section className="flex items-center justify-between p-3 lg:order-4 lg:col-start-2 lg:rounded-card lg:p-5">
        <Link to={`/search?seller=${p.seller.slug}`} className="flex items-center gap-2">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-pink-soft font-bold text-pink">{p.seller.name.charAt(0)}</span>
          <span>
            <span className="t-body block font-semibold">{p.seller.name}</span>
            <span className="t-meta text-ink-600">{p.seller.isMall ? "LazMall · " : ""}{p.seller.city}</span>
          </span>
        </Link>
        <Icon name="chevron" size={16} />
      </Section>

      <Section className="p-3 lg:order-5 lg:col-start-2 lg:rounded-card lg:p-5">
        <h2 className="t-body mb-2 font-semibold">Specifications</h2>
        <dl className="t-body grid grid-cols-[110px_1fr] gap-y-1">
          {p.specs.map((s) => (
            <div key={s.label} className="contents"><dt className="text-ink-600">{s.label}</dt><dd>{s.value}</dd></div>
          ))}
        </dl>
        <p className="t-body mt-2 text-ink-600">{p.description}</p>
      </Section>

      <Section className="p-3 lg:order-6 lg:col-start-2 lg:rounded-card lg:p-5">
        <h2 className="t-body mb-2 font-semibold">Ratings &amp; Reviews ({p.reviewSummary.count})</h2>
        {p.reviewSummary.latest.length === 0 ? (
          <p className="t-meta text-ink-400">No reviews yet.</p>
        ) : (
          <ul className="divide-y divide-hairline">
            {p.reviewSummary.latest.map((r) => (
              <li key={r.id} className="py-2"><RatingStars rating={r.rating} /><p className="t-body">{r.body}</p><p className="t-meta text-ink-400">{r.author}</p></li>
            ))}
          </ul>
        )}
      </Section>

      <div className="fixed bottom-14 left-1/2 z-30 flex w-full max-w-[430px] -translate-x-1/2 items-center gap-2 border-t border-hairline bg-surface p-2 md:bottom-0 lg:static lg:z-auto lg:order-3 lg:col-start-2 lg:mb-2 lg:max-w-none lg:translate-x-0 lg:rounded-card lg:border lg:p-4">
        <button
          type="button"
          aria-label="Add to wishlist"
          onClick={() => (user ? wish.mutate() : void navigate(loginNext))}
          className="flex h-10 w-10 items-center justify-center text-ink-600"
        >
          <Icon name="heart" filled={wish.isSuccess} className={wish.isSuccess ? "text-pink" : ""} />
        </button>
        <button
          type="button"
          onClick={() => add.mutate({ variantId: variant?.id ?? "" })}
          disabled={add.isPending}
          className="t-body flex-1 rounded-pill border border-pink py-2.5 font-semibold text-pink"
        >
          {add.isSuccess ? "Added ✓" : "Add to Cart"}
        </button>
        <button
          type="button"
          onClick={() => void add.mutateAsync({ variantId: variant?.id ?? "" }).then(() => navigate(user ? "/checkout" : "/login?next=/checkout"))}
          className="t-body flex-1 rounded-pill bg-pink py-2.5 font-semibold text-white"
        >
          Buy Now
        </button>
      </div>
      {add.isError ? (
        <p role="alert" className="t-meta fixed bottom-28 left-1/2 -translate-x-1/2 rounded-badge bg-ink-900 px-3 py-1 text-white">{add.error.message}</p>
      ) : null}
      </div>
      <MoreProducts title="You may also like" />
    </div>
  );
}
