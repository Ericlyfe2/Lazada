import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { COLLECTIONS, type CategoryNode } from "@lazaada/shared";
import { api } from "../../lib/api";
import { dollarsToCents } from "../../lib/hooks";
import { Icon } from "../../components/ui/Icon";
import { HeroFx } from "../../components/ui/HeroFx";
import { ProductFeed } from "../../components/ui/ProductFeed";

const SORTS = [
  { v: "sold", l: "Popular" }, { v: "best_selling", l: "Best selling" }, { v: "price_asc", l: "Price: low" }, { v: "price_desc", l: "Price: high" }, { v: "newest", l: "Newest" },
] as const;

export function SearchPage() {
  const { slug } = useParams();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const [sheet, setSheet] = useState(false);
  const [q, setQ] = useState(sp.get("q") ?? "");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [brand, setBrand] = useState(sp.get("brand") ?? "");
  const [inStock, setInStock] = useState(sp.get("inStock") === "true");
  const collection = COLLECTIONS.find((c) => c.key === sp.get("collection"));
  const heading = collection?.title ?? (sp.get("deals") === "true" ? "Deals" : sp.get("brand"));
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<{ categories: CategoryNode[] }>("/categories"), enabled: Boolean(slug) });
  const sort = sp.get("sort") ?? "sold";
  const category = slug ?? sp.get("category") ?? undefined;
  const current = cats.data?.categories.find((c) => c.slug === slug);
  useDocumentTitle(current?.name ?? heading ?? (sp.get("q") ? `Search: ${sp.get("q")}` : "Search"));

  const patch = (k: string, v: string | undefined) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v); else n.delete(k);
    setSp(n, { replace: true });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (slug) void navigate(`/search?q=${encodeURIComponent(q)}`); else patch("q", q.trim() || undefined);
  };
  const apply = () => {
    const n = new URLSearchParams(sp);
    const lo = dollarsToCents(min), hi = dollarsToCents(max);
    if (lo) n.set("minPrice", lo); else n.delete("minPrice");
    if (hi) n.set("maxPrice", hi); else n.delete("maxPrice");
    if (brand.trim()) n.set("brand", brand.trim()); else n.delete("brand");
    if (inStock) n.set("inStock", "true"); else n.delete("inStock");
    setSp(n, { replace: true });
    setSheet(false);
  };

  return (
    <div>
      <header className="sticky top-[var(--page-top)] z-30 overflow-hidden" style={{ background: "var(--brand-pink-grad)" }}>
        <HeroFx />
        <form onSubmit={submit} role="search" className="relative flex items-center gap-2 px-3 pb-2 pt-3">
          <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" placeholder="Search Lazaada" className="min-w-0 flex-1 rounded-pill border border-hairline bg-surface-alt px-3 py-1.5 outline-none" />
          <Link to="/image-search" aria-label="Search by image" className="p-1.5 text-ink-600 hover:text-pink"><Icon name="camera" size={20} /></Link>
          <button type="submit" className="rounded-pill bg-pink px-3 py-1.5 font-semibold text-white">Search</button>
        </form>
        <div className="relative flex items-center gap-3 px-3 pb-2">
          {/* the sort row scrolls sideways on phones; Filter stays put, set apart by a divider */}
          <div role="group" aria-label="Sort" className="no-scrollbar flex min-w-0 flex-1 gap-4 overflow-x-auto">
            {SORTS.map((s) => (
              <button key={s.v} type="button" aria-pressed={sort === s.v} onClick={() => patch("sort", s.v)} className={`t-body shrink-0 py-1 ${sort === s.v ? "font-semibold text-pink" : "text-ink-600"}`}>{s.l}</button>
            ))}
          </div>
          <button type="button" onClick={() => setSheet(true)} className="t-body shrink-0 border-l border-ink-600/30 py-1 pl-3 font-semibold text-ink-900">Filter</button>
        </div>
      </header>

      {slug ? (
        <div className="bg-surface px-3 pb-3">
          <div className="rounded-card bg-pink-soft p-4"><h1 className="t-display">{current?.name ?? slug}</h1></div>
          <div className="no-scrollbar mt-2 flex gap-2 overflow-x-auto">
            {cats.data?.categories.map((c) => (
              <Link key={c.id} to={`/c/${c.slug}`} className={`t-meta shrink-0 rounded-pill px-3 py-1 ${c.slug === slug ? "bg-pink text-white" : "bg-surface-alt text-ink-600"}`}>{c.name}</Link>
            ))}
          </div>
        </div>
      ) : null}

      {!slug && heading ? <h1 className="t-title px-3 pt-3">{heading}</h1> : null}

      <div className="pt-2">
        <ProductFeed
          params={{ q: sp.get("q") ?? undefined, category, sort, minPrice: sp.get("minPrice") ?? undefined, maxPrice: sp.get("maxPrice") ?? undefined, seller: sp.get("seller") ?? undefined, mall: sp.get("mall") ?? undefined, brand: sp.get("brand") ?? undefined, collection: sp.get("collection") ?? undefined, inStock: sp.get("inStock") ?? undefined, deals: sp.get("deals") ?? undefined }}
          empty={{ title: "No products match your search.", action: { label: "Back to home", to: "/" } }}
        />
      </div>

      {sheet ? (
        <div className="fixed inset-0 z-50 flex items-end bg-black/40" role="dialog" aria-modal="true" aria-label="Filters" onClick={() => setSheet(false)}>
          <div className="mx-auto w-full max-w-[430px] rounded-t-card bg-surface p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between"><h2 className="t-title">Filters</h2>
              <button type="button" aria-label="Close filters" onClick={() => setSheet(false)}><Icon name="close" /></button></div>
            <p className="t-body mb-2">Price range (USD)</p>
            <div className="flex items-center gap-2">
              <input inputMode="decimal" aria-label="Minimum price in US dollars" placeholder="Min" value={min} onChange={(e) => setMin(e.target.value)} className="w-full rounded-badge border border-hairline px-2 py-2" />
              <span>–</span>
              <input inputMode="decimal" aria-label="Maximum price in US dollars" placeholder="Max" value={max} onChange={(e) => setMax(e.target.value)} className="w-full rounded-badge border border-hairline px-2 py-2" />
            </div>
            <p className="t-meta mt-1 text-ink-400">Filters use the base USD price.</p>
            <label className="t-body mt-3 block">Brand
              <input aria-label="Brand" value={brand} onChange={(e) => setBrand(e.target.value)} className="mt-1 w-full rounded-badge border border-hairline px-2 py-2" />
            </label>
            <label className="t-body mt-3 flex items-center gap-2"><input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} /> In stock only</label>
            <button type="button" onClick={apply} className="mt-4 w-full rounded-pill bg-pink py-2.5 font-semibold text-white">Apply</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
