import { Link } from "react-router";
import { noPhoto } from "../../lib/imageFallback";
import { HorizontalRail, RailItem } from "./HorizontalRail";

// Representative product photos from the project's own demo image bucket (public-read), used only to
// identify what each banner leads to. See packages/api/src/db/demoPhotos.ts for the source list.
const PHOTO = "https://br-tiny-thunder-aq0xn1qb.storage.c-8.us-east-1.aws.neon.tech/product-images/demo";

// Banners say where they lead and nothing more: no discount, price or delivery promise that the catalogue cannot back.
const BANNERS = [
  { to: "/search?sort=newest", kicker: "JUST IN", title: "New arrivals", sub: "The latest products", bg: "linear-gradient(135deg,#ff2e7e,#ff8a3d)", img: `${PHOTO}/smart-watch-9ec70143.jpg` },
  { to: "/c/fashion", kicker: "STYLE", title: "New styles", sub: "Everyday fashion", bg: "linear-gradient(135deg,#7b2ff7,#f107a3)", img: `${PHOTO}/ankara-dress-b5349cf0.jpg` },
  { to: "/c/groceries", kicker: "PANTRY", title: "Groceries", sub: "Everyday food", bg: "linear-gradient(135deg,#0fa968,#7ed957)", img: `${PHOTO}/basmati-rice-5kg-73f590c4.jpg` },
  { to: "/c/appliances", kicker: "HOME", title: "Appliances", sub: "For the kitchen and house", bg: "linear-gradient(135deg,#1e63ff,#2fd0ff)", img: `${PHOTO}/blender-1-5l-208b81b7.jpg` },
  { to: "/c/beauty", kicker: "GLOW UP", title: "Beauty picks", sub: "Serums, skincare & scents", bg: "linear-gradient(135deg,#ff6fa5,#ffb36b)", img: `${PHOTO}/eau-de-parfum-50ml-a69589bb.jpg` },
] as const;

const PERKS = ["Pay on delivery", "All prices in US dollars"];

/** Colourful promo carousel plus a trust bar, as on the reference app. */
export function PromoBanners() {
  return (
    <div>
      <HorizontalRail wrap={false}>
        {BANNERS.map((b) => (
          <RailItem key={b.title} className="w-[78%] max-w-[320px] lg:w-auto lg:max-w-none lg:flex-1">
            <Link to={b.to} className="relative flex h-28 flex-col justify-center overflow-hidden rounded-card p-4 pr-24 text-white transition-transform duration-200 hover:-translate-y-0.5 lg:h-32" style={{ background: b.bg }}>
              <span className="t-meta font-bold tracking-wider opacity-90">{b.kicker}</span>
              <span className="text-xl font-extrabold leading-tight">{b.title}</span>
              <span className="t-meta opacity-95">{b.sub}</span>
              <span aria-hidden="true" className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-white/20" />
              <span aria-hidden="true" className="absolute -bottom-8 right-8 h-20 w-20 rounded-full bg-white/15" />
              <img
                src={b.img}
                alt=""
                loading="lazy"
                onError={noPhoto}
                className="absolute right-3 top-1/2 h-16 w-16 -translate-y-1/2 rounded-xl object-cover shadow-lg ring-2 ring-white/50 lg:h-[72px] lg:w-[72px]"
              />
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
