import { ProductShelf } from "../../components/ui/ProductShelf";
import { QuantityStepper } from "../../components/ui/QuantityStepper";
import { ApiError } from "../../lib/api";
import { noPhoto } from "../../lib/imageFallback";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { NotFoundPage } from "../misc/Misc";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Page, ProductCard, ProductDetail, RelatedPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useAddToCart } from "../../lib/hooks";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { HeroFx } from "../../components/ui/HeroFx";
import { Icon } from "../../components/ui/Icon";
import { PriceTag } from "../../components/ui/PriceTag";
import { RatingStars } from "../../components/ui/RatingStars";
import { ErrorCard, Section } from "../../components/ui/States";
import { useSupportConfig } from "../../components/support/SupportChat";

export function ProductPage() {
  const { slug = "" } = useParams();
  const { currency } = useCurrency();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const add = useAddToCart();
  const support = useSupportConfig();
  const [variantId, setVariantId] = useState<string | undefined>();
  const [dot, setDot] = useState(0);
  const [qty, setQty] = useState(1);
  const [shared, setShared] = useState("");
  // read once per product, before this page records itself
  const [recentSlugs, setRecentSlugs] = useState<string[]>([]);
  const q = useQuery({ queryKey: ["product", currency, slug], queryFn: () => api<ProductDetail>(`/products/${slug}`) });
  const p = q.data;
  const loadedSlug = p?.slug;
  useDocumentTitle(p?.title);

  useEffect(() => {
    if (!loadedSlug) return;
    const recent = (JSON.parse(localStorage.getItem("recent") ?? "[]") as string[]).filter((s) => s !== loadedSlug);
    setRecentSlugs(recent.slice(0, 10));
    setQty(1);
    setShared("");
    localStorage.setItem("recent", JSON.stringify([loadedSlug, ...recent].slice(0, 12)));
  }, [loadedSlug]);

  const more = useQuery({ queryKey: ["related", currency, slug], queryFn: () => api<RelatedPayload>(`/products/${slug}/related`), enabled: Boolean(loadedSlug) });
  const seen = useQuery({
    queryKey: ["recent", currency, recentSlugs],
    queryFn: () => api<Page<ProductCard>>(`/products?${new URLSearchParams({ slugs: recentSlugs.join(","), limit: "10" }).toString()}`),
    enabled: recentSlugs.length > 0,
  });

  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ title: p?.title ?? "Lazaada", url });
      else { await navigator.clipboard.writeText(url); setShared("Link copied"); }
    } catch {
      /* the shopper closed the share sheet, or the browser refused the clipboard */
    }
  };

  // The wishlist is the source of truth for the heart: filled when this product is saved, and a tap saves or removes it.
  const wishlist = useQuery({ queryKey: ["wishlist", currency], queryFn: () => api<{ items: ProductCard[] }>("/wishlist"), enabled: Boolean(user) });
  const saved = Boolean(p && wishlist.data?.items.some((i) => i.id === p.id));
  const wish = useMutation({
    mutationFn: (save: boolean) => api(`/wishlist/${p?.id ?? ""}`, { method: save ? "POST" : "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["wishlist"] }),
  });
  const heart = wish.isPending ? wish.variables : saved;

  if (q.error instanceof ApiError && q.error.status === 404) return <NotFoundPage />;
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
      <div className="relative bg-surface lg:sticky lg:top-[calc(var(--page-top)+0.5rem)] lg:col-start-1 lg:row-span-8 lg:row-start-1 lg:overflow-hidden lg:rounded-card">
        <div
          onScroll={(e) => setDot(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
          className="no-scrollbar flex snap-x snap-mandatory overflow-x-auto"
          aria-label="Product images"
        >
          {p.images.map((u, i) => (
            <img key={u} id={`photo-${i}`} src={u} alt={i === 0 ? p.title : `${p.title}, photo ${i + 1}`} onError={noPhoto} className="aspect-square w-full shrink-0 snap-center object-cover" />
          ))}
        </div>
        <div className="absolute bottom-2 left-0 right-0 flex justify-center gap-1" aria-hidden="true">
          {p.images.map((u, i) => <span key={u} className={`h-1.5 w-1.5 rounded-full ${i === dot ? "bg-pink" : "bg-white/70"}`} />)}
        </div>
        {p.images.length > 1 ? (
          <div className="no-scrollbar hidden gap-2 overflow-x-auto p-2 lg:flex">
            {p.images.map((u, i) => (
              <button key={u} type="button" aria-label={`Show photo ${i + 1}`} aria-pressed={i === dot} onClick={() => document.getElementById(`photo-${i}`)?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" })} className={`h-16 w-16 shrink-0 overflow-hidden rounded-badge border-2 ${i === dot ? "border-pink" : "border-transparent"}`}>
                <img src={u} alt="" onError={noPhoto} className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <Section className="relative space-y-2 overflow-hidden bg-[image:var(--brand-pink-grad)] p-3 lg:order-1 lg:col-start-2 lg:rounded-card lg:p-5 [&>*:not(.fx-layer)]:relative">
        <HeroFx />
        <PriceTag price={price} compareAt={p.compareAt} discountPct={p.discountPct} />
        <h1 className="t-body">
          {p.seller.isMall ? <span className="t-badge mr-1 rounded-badge bg-mall px-1 py-0.5 text-white">LazMall</span> : null}{p.title}
        </h1>
        <div className="flex items-center justify-between"><RatingStars rating={p.rating} sold={p.soldCount} /><Link to="/support" className="t-meta text-ink-600 underline">Questions? Ask support</Link></div>
        {p.coinSavings ? <p className="t-meta text-accent-orange">Coins save {p.coinSavings.formatted}</p> : null}
        <p className="t-meta text-accent-green">{p.freeShipping ? "Free shipping" : "Shipping calculated at checkout"}</p>
        {p.brand ? <p className="t-meta text-ink-600">Brand: <Link to={`/search?brand=${encodeURIComponent(p.brand)}`} className="underline">{p.brand}</Link></p> : null}
        <p className="t-meta text-ink-600">SKU: {variant?.sku ?? "not stated"}</p>
        <p className="t-meta font-semibold" data-testid="stock-line">{!variant || variant.stock < 1 ? "Out of stock" : variant.stock <= 5 ? `Only ${variant.stock} left` : "In stock"}</p>
        <button type="button" onClick={() => void share()} className="t-meta font-semibold text-pink">{shared || "Share"}</button>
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
              onClick={() => { setVariantId(v.id); setQty(1); }}
              className={`t-body rounded-pill border px-3 py-1 ${variant?.id === v.id ? "border-pink bg-pink-soft text-pink" : "border-hairline"} disabled:text-ink-400 disabled:line-through`}
            >
              {v.name} · {v.price.formatted}
            </button>
          ))}
        </div>
        {variant && variant.stock > 0 ? (
          <div className="mt-3 flex items-center gap-3"><span className="t-body">Quantity</span><QuantityStepper qty={Math.min(qty, variant.stock)} max={variant.stock} onChange={(n) => setQty(Math.max(1, Math.min(n, variant.stock)))} /></div>
        ) : null}
      </Section>

      <Section className="p-3 lg:order-4 lg:col-start-2 lg:rounded-card lg:p-5">
        <Link to={`/search?seller=${p.seller.slug}`} className="flex items-center justify-between gap-2" aria-label={`View shop: ${p.seller.name}`}>
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-pink-soft font-bold text-pink">{p.seller.name.charAt(0)}</span>
            <span className="min-w-0">
              <span className="t-body block truncate font-semibold">{p.seller.name}</span>
              <span className="t-meta text-ink-600">{p.seller.isMall ? "LazMall · " : ""}{p.seller.city}</span>
            </span>
          </span>
          <span className="t-meta flex shrink-0 items-center gap-0.5 font-semibold text-pink">View shop<Icon name="chevron" size={14} /></span>
        </Link>
        {/* Questions about an item go to Lazaada support, who answer for the shop; sellers have no inbox of their own. */}
        <p className="t-meta mt-3 text-ink-600">Questions about this item? Our support team answers for the shop.</p>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Link to={`/support?about=${encodeURIComponent(p.title)}`} data-testid="ask-about-item" className="t-body flex items-center justify-center gap-1.5 rounded-pill border border-hairline py-2 font-semibold hover:border-pink/50 hover:text-pink">
            <Icon name="chat" size={16} />Chat
          </Link>
          <a href={support.data?.telUrl ?? "tel:+15715041126"} className="t-body flex items-center justify-center gap-1.5 rounded-pill border border-hairline py-2 font-semibold hover:border-pink/50 hover:text-pink">
            <Icon name="phone" size={16} />Call
          </a>
        </div>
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
          aria-label={heart ? "Remove from wishlist" : "Save to wishlist"}
          aria-pressed={heart}
          data-testid="wishlist-toggle"
          onClick={() => (user ? wish.mutate(!heart) : void navigate(loginNext))}
          disabled={wish.isPending || (Boolean(user) && wishlist.isPending)}
          className="flex h-10 w-10 items-center justify-center text-ink-600"
        >
          <Icon name="heart" filled={heart} className={heart ? "text-pink" : ""} />
        </button>
        <button
          type="button"
          onClick={() => add.mutate({ variantId: variant?.id ?? "", qty })}
          disabled={add.isPending || !variant || variant.stock < 1}
          className="t-body flex-1 rounded-pill border border-pink py-2.5 font-semibold text-pink"
        >
          {add.isSuccess ? "Added ✓" : "Add to Cart"}
        </button>
        <button
          type="button"
          disabled={add.isPending || !variant || variant.stock < 1}
          onClick={() => void add.mutateAsync({ variantId: variant?.id ?? "", qty }).then(() => navigate(user ? "/checkout" : "/login?next=/checkout"))}
          className="t-body flex-1 rounded-pill bg-pink py-2.5 font-semibold text-white"
        >
          Buy Now
        </button>
      </div>
      {add.isError ? (
        <p role="alert" className="t-meta fixed bottom-28 left-1/2 -translate-x-1/2 rounded-badge bg-ink-900 px-3 py-1 text-white">{add.error.message}</p>
      ) : null}
      </div>
      <div className="mt-3 pb-16">
        {more.data?.related.length ? <Section><ProductShelf title="You may also like" items={more.data.related} seeAllTo={`/c/${p.category.slug}`} /></Section> : null}
        {more.data?.similar.length ? <Section><ProductShelf title={p.brand ? `More from ${p.brand}` : "Similar price"} items={more.data.similar} /></Section> : null}
        {seen.data?.items.length ? <Section><ProductShelf title="Recently viewed" items={seen.data.items} /></Section> : null}
      </div>
    </div>
  );
}
