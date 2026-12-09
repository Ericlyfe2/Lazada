import { useState, type FormEvent } from "react";
import { AddToCartButton } from "../../components/ui/AddToCartButton";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { MallPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { useCurrency } from "../../providers/CurrencyProvider";
import { CurrencySwitcher } from "../../components/ui/CurrencySwitcher";
import { HeroFx } from "../../components/ui/HeroFx";
import { HorizontalRail, RailItem } from "../../components/ui/HorizontalRail";
import { Icon } from "../../components/ui/Icon";
import { BrandStrip } from "../../components/ui/BrandStrip";
import { PromoBanners } from "../../components/ui/PromoBanners";
import { PriceTag } from "../../components/ui/PriceTag";
import { ProductFeed } from "../../components/ui/ProductFeed";
import { ErrorCard, Section } from "../../components/ui/States";

export function MallPage() {
  const { currency } = useCurrency();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [tab, setTab] = useState("special");
  const mall = useQuery({ queryKey: ["mall", currency], queryFn: () => api<MallPayload>("/mall") });
  const d = mall.data;
  const active = d?.tabs.find((t) => t.key === tab);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) void navigate(`/search?q=${encodeURIComponent(q.trim())}&mall=true`);
  };

  return (
    <div>
      <header className="sticky top-0 z-30 overflow-hidden md:top-14" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <div className="relative mx-auto flex max-w-5xl items-center gap-2 px-3 py-2 lg:gap-4 lg:py-3">
          <Link to="/mall" className="flex items-center gap-1 font-extrabold text-mall" aria-label="Lazaada Mall home">
            <Icon name="mall" size={28} /><span className="t-title">Lazaada<br />Mall</span>
          </Link>
          <form onSubmit={submit} role="search" className="flex flex-1 items-center overflow-hidden rounded-badge border-2 border-mall">
            <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the mall" placeholder="Search the mall" className="min-w-0 flex-1 px-2 py-1.5 outline-none" />
            <button type="submit" aria-label="Search" className="bg-mall px-2.5 py-2 text-white"><Icon name="search" size={18} /></button>
          </form>
          <button type="button" onClick={() => setDrawer(true)} className="t-meta flex items-center gap-1 font-semibold">
            All Brands <Icon name="menu" size={18} />
          </button>
        </div>
        <div className="relative mx-auto flex max-w-5xl justify-end px-3 pb-2"><CurrencySwitcher compact /></div>
      </header>

      {mall.isError ? <ErrorCard onRetry={() => void mall.refetch()} message="Couldn't load the mall." /> : null}

      <Section><PromoBanners /></Section>
      <Section><BrandStrip title="Official Brands" /></Section>

      {d ? (
        <>
          <Section>
            <HorizontalRail>
              {d.banners.map((p) => (
                <RailItem key={p.id} className="relative w-32 lg:w-52">
                  <Link to={`/p/${p.slug}`} className="block rounded-card border border-hairline p-1">
                    <img src={p.imageUrl ?? ""} alt="" loading="lazy" className="aspect-square w-full rounded-card object-cover" />
                    <PriceTag price={p.price} discountPct={p.discountPct} accent="mall" />
                  </Link>
                  <AddToCartButton productId={p.id} title={p.title} tone="mall" size="sm" className="right-2 top-2" />
                </RailItem>
              ))}
            </HorizontalRail>
            <HorizontalRail>
              {d.brands.map((b) => (
                <RailItem key={b.id}>
                  <Link to={`/search?seller=${b.slug}`} className="t-body flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 whitespace-nowrap">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-mall t-badge text-white">{b.name.charAt(0)}</span>{b.name}
                  </Link>
                </RailItem>
              ))}
            </HorizontalRail>
            <ul className="t-meta flex items-center justify-between bg-ink-900 px-3 py-2 text-white lg:justify-center lg:gap-12 lg:py-2.5">
              {d.trustBar.map((t) => <li key={t} className="flex items-center gap-1"><Icon name="check" size={14} />{t}</li>)}
            </ul>
          </Section>

          <Section>
            <div className="flex items-center justify-between px-3 pt-3 lg:px-4 lg:pt-4"><h2 className="t-title text-mall">Trending Now</h2></div>
            <div className="grid grid-cols-2 gap-2 p-3 lg:gap-4 lg:p-4">
              {d.trends.map((t) => (
                <div key={t.title} className="rounded-card bg-pink-soft p-2 transition-shadow duration-200 hover:shadow-md lg:p-4">
                  <p className="t-body text-center font-semibold">{t.title}</p>
                  <p className="t-meta line-clamp-1 text-center text-ink-600">{t.hashtags.join(" ")}</p>
                  <div className="mx-auto mt-1 grid max-w-sm grid-cols-2 gap-1 lg:mt-2 lg:gap-2">
                    {t.items.map((p, i) => (
                      <Link key={p.id} to={`/p/${p.slug}`} className="relative block">
                        <span className="t-badge absolute left-0 top-0 z-10 rounded-badge bg-accent-yellow px-1">TOP {i + 1}</span>
                        <img src={p.imageUrl ?? ""} alt={p.title} loading="lazy" className="aspect-square w-full rounded-card object-cover" />
                      </Link>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <div role="tablist" aria-label="Mall sections" className="no-scrollbar sticky top-[89px] z-20 flex gap-5 overflow-x-auto bg-surface px-3 md:top-[145px] lg:gap-8 lg:px-4">
            {d.tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`t-body shrink-0 border-b-2 py-2.5 ${tab === t.key ? "border-mall font-semibold text-mall" : "border-transparent text-ink-600"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </>
      ) : !mall.isError ? (
        <div className="m-2 space-y-2" aria-hidden="true"><div className="skeleton h-32 rounded-card" /><div className="skeleton h-24 rounded-card" /></div>
      ) : null}

      <div className="pt-2">
        <ProductFeed params={{ mall: "true", category: active?.categorySlug ?? undefined }} variant="mall" />
      </div>

      {drawer && d ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" role="dialog" aria-modal="true" aria-label="All brands" onClick={() => setDrawer(false)}>
          <div className="h-full w-72 overflow-y-auto bg-surface p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between"><h2 className="t-title">All Brands</h2>
              <button type="button" aria-label="Close brands" onClick={() => setDrawer(false)}><Icon name="close" /></button></div>
            <ul className="divide-y divide-hairline">
              {d.brands.map((b) => (
                <li key={b.id}><Link to={`/search?seller=${b.slug}`} onClick={() => setDrawer(false)} className="t-body flex items-center justify-between py-3">{b.name}<span className="t-meta text-ink-400">{b.city}</span></Link></li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
