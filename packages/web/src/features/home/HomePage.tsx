import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { HomePayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { takeEarly } from "../../lib/early";
import { useAuth } from "../../providers/AuthProvider";
import { useCurrency } from "../../providers/CurrencyProvider";
import { CurrencySwitcher } from "../../components/ui/CurrencySwitcher";
import { HeroFx } from "../../components/ui/HeroFx";
import { FlashSale } from "../../components/ui/FlashSale";
import { HorizontalRail, RailItem } from "../../components/ui/HorizontalRail";
import { Storefront } from "./Storefront";
import { Icon } from "../../components/ui/Icon";
import { PromoBanners } from "../../components/ui/PromoBanners";
import { ErrorCard, Section } from "../../components/ui/States";
import { useToast } from "../../components/ui/Toast";

export function HomePage() {
  const { currency } = useCurrency();
  const { user, ready } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [scrolled, setScrolled] = useState(false);

  // Visual search is not built yet. Rather than a dead button, the camera opens the photo picker and,
  // once an image is chosen, says so honestly instead of pretending to search.
  const onImagePicked = () => {
    toast("Visual search is coming soon — for now, type what you're looking for.", "info");
    if (imageInputRef.current) imageInputRef.current.value = "";
  };
  // Asked once per visit (and again on sign-in), so the Flash Sale does not swap while the shopper moves around.
  const home = useQuery({ queryKey: ["home", currency], staleTime: Infinity, queryFn: () => (takeEarly<HomePayload>("home", currency)?.catch(() => api<HomePayload>("/home?limit=1")) ?? api<HomePayload>("/home?limit=1")) });

  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40);
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) void navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  const d = home.data;

  return (
    <div className="relative">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[210px] overflow-hidden lg:h-[250px]" style={{ background: "var(--brand-pink-grad)" }} aria-hidden="true">
        <HeroFx />
      </div>
      <header className={`sticky top-0 z-30 md:top-14 ${scrolled ? "bg-surface shadow-sm" : "bg-transparent"}`}>
        <form onSubmit={submit} role="search" className="mx-auto flex max-w-3xl items-center gap-2 px-3 pb-1 pt-3 lg:pt-5">
          <div className="flex flex-1 items-center rounded-pill border-2 border-pink bg-surface pl-3">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search Lazaada"
              aria-label="Search products"
              className="min-w-0 flex-1 bg-transparent py-1.5 outline-none"
            />
            <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={onImagePicked} aria-hidden="true" tabIndex={-1} />
            <button type="button" aria-label="Search by image" onClick={() => imageInputRef.current?.click()} className="px-2 text-ink-600"><Icon name="camera" size={20} /></button>
            <button type="submit" className="rounded-pill bg-pink px-4 py-1.5 t-body font-semibold text-white">Search</button>
          </div>
          <CurrencySwitcher />
        </form>
        {!scrolled ? (
          <div className="no-scrollbar min-h-[34px] flex gap-2 overflow-x-auto px-3 pb-2 lg:justify-center" aria-label="Trending searches">
            {(d?.trending ?? []).map((t) => (
              <Link key={t} to={`/search?q=${encodeURIComponent(t)}`} className="t-meta shrink-0 rounded-badge bg-surface-alt px-2 py-1 text-ink-600">{t}</Link>
            ))}
          </div>
        ) : null}
      </header>

      {home.isError ? <ErrorCard onRetry={() => void home.refetch()} message="Couldn't load the home page." /> : null}

      {d ? (
        <>
          <Section className="mt-2">
            <HorizontalRail>
              <RailItem>
                <Link to="/account" className="flex h-[72px] w-36 items-center gap-2 rounded-card bg-pink-soft px-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-yellow"><Icon name="coin" size={22} /></span>
                  <span><span className="t-body block font-semibold">Claim Coins</span><span className="t-meta text-pink">+40 coins</span></span>
                </Link>
              </RailItem>
              {d.categories.map((c) => (
                <RailItem key={c.id}>
                  <Link to={`/c/${c.slug}`} className="group flex w-16 flex-col items-center gap-1 text-center lg:w-24">
                    <span className="h-14 w-14 overflow-hidden rounded-full bg-surface-alt transition-transform duration-200 group-hover:scale-110 lg:h-16 lg:w-16">{c.iconUrl ? <img src={c.iconUrl} alt="" loading="lazy" className="h-full w-full object-cover" /> : null}</span>
                    <span className="t-meta line-clamp-2 text-ink-900">{c.name}</span>
                  </Link>
                </RailItem>
              ))}
            </HorizontalRail>
          </Section>

          <Section><PromoBanners /></Section>

          <Section><FlashSale endsAt={d.flashSale.endsAt} serverNow={d.serverNow} items={d.flashSale.items} /></Section>

        </>
      ) : !home.isError ? (
        <div className="mt-2" aria-hidden="true">
          <div className="skeleton mb-2 h-[104px]" /><div className="skeleton mb-2 h-[204px]" /><div className="skeleton mb-2 h-[204px]" />
        </div>
      ) : null}

      {d ? <Storefront /> : null}

      {d && d.categories.length > 0 ? (
        <Section className="mt-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="t-title font-bold text-ink-900">Shop by category</h2>
            <Link to="/search" className="t-meta font-semibold text-pink">Shop all →</Link>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
            {d.categories.map((c) => (
              <Link
                key={c.id}
                to={`/c/${c.slug}`}
                className="group flex flex-col items-center gap-2 rounded-card border border-hairline bg-surface p-3 text-center transition-colors hover:border-pink/50 hover:bg-pink-soft"
              >
                <span className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-full bg-surface-alt transition-transform duration-200 group-hover:scale-105">
                  {c.iconUrl ? <img src={c.iconUrl} alt="" loading="lazy" className="h-full w-full object-cover" /> : <Icon name="grid" size={22} />}
                </span>
                <span className="t-meta line-clamp-2 font-medium text-ink-900">{c.name}</span>
              </Link>
            ))}
          </div>
          <div className="mt-5 text-center">
            <Link to="/search" className="inline-block rounded-pill bg-pink px-6 py-2.5 t-body font-semibold text-white">Shop all products</Link>
          </div>
        </Section>
      ) : null}

      {ready && !user ? (
        <div className="fixed bottom-14 left-1/2 z-30 flex w-full max-w-[430px] -translate-x-1/2 items-center justify-between bg-ink-900/90 px-3 py-2 text-white md:hidden">
          <span className="t-body">Log in to enjoy first-order benefits!</span>
          <Link to="/login" className="t-body rounded-badge bg-pink px-3 py-1.5 font-semibold">Log in now</Link>
        </div>
      ) : null}
      <div className="h-12 md:hidden" />
    </div>
  );
}
