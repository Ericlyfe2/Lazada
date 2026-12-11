import { Link } from "react-router";
import { HorizontalRail, RailItem } from "./HorizontalRail";

// Banners say where they lead and nothing more: no discount, price or delivery promise that the catalogue cannot back.
const BANNERS = [
  { to: "/search?sort=newest", kicker: "JUST IN", title: "New arrivals", sub: "The latest products", bg: "linear-gradient(135deg,#ff2e7e,#ff8a3d)" },
  { to: "/c/fashion", kicker: "STYLE", title: "Kente & Ankara", sub: "African fashion", bg: "linear-gradient(135deg,#7b2ff7,#f107a3)" },
  { to: "/c/groceries", kicker: "PANTRY", title: "Groceries", sub: "Everyday food", bg: "linear-gradient(135deg,#0fa968,#7ed957)" },
  { to: "/c/appliances", kicker: "HOME", title: "Appliances", sub: "For the kitchen and house", bg: "linear-gradient(135deg,#1e63ff,#2fd0ff)" },
  { to: "/c/beauty", kicker: "GLOW UP", title: "Beauty picks", sub: "Shea, serums & scents", bg: "linear-gradient(135deg,#ff6fa5,#ffb36b)" },
] as const;

const PERKS = ["Pay on delivery", "Prices in cedis or US dollars"];

/** Colourful promo carousel plus a trust bar, as on the reference app. */
export function PromoBanners() {
  return (
    <div>
      <HorizontalRail wrap={false}>
        {BANNERS.map((b) => (
          <RailItem key={b.title} className="w-[78%] max-w-[320px] lg:w-auto lg:max-w-none lg:flex-1">
            <Link to={b.to} className="relative flex h-28 flex-col justify-center overflow-hidden rounded-card p-4 text-white transition-transform duration-200 hover:-translate-y-0.5 lg:h-32" style={{ background: b.bg }}>
              <span className="t-meta font-bold tracking-wider opacity-90">{b.kicker}</span>
              <span className="text-xl font-extrabold leading-tight">{b.title}</span>
              <span className="t-meta opacity-95">{b.sub}</span>
              <span aria-hidden="true" className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-white/20" />
              <span aria-hidden="true" className="absolute -bottom-8 right-8 h-20 w-20 rounded-full bg-white/15" />
            </Link>
          </RailItem>
        ))}
      </HorizontalRail>
      <div className="no-scrollbar flex gap-4 overflow-x-auto bg-ink-900 px-3 py-1.5 text-white lg:justify-center lg:gap-10 lg:py-2">
        {PERKS.map((p) => <span key={p} className="t-meta shrink-0">✓ {p}</span>)}
      </div>
    </div>
  );
}
