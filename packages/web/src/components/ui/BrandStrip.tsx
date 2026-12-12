import { Link } from "react-router";
import { HorizontalRail, RailItem } from "./HorizontalRail";

const BRANDS = ["Liberty Mega Mall", "Lone Star Tech", "Glow USA", "HomeStar", "Heritage Fashion", "Sunset Beauty Bar", "Rocky Gadgets", "Sporty USA", "Bayou Bags", "Coastal Crafts"];
const HUES = [330, 265, 150, 210, 25, 345, 195, 100, 285, 40];

/** Round brand badges linking to a mall search. */
export function BrandStrip({ title = "Top Brands" }: { title?: string }) {
  return (
    <HorizontalRail title={title} spread>
      {BRANDS.map((b, i) => (
        <RailItem key={b} className="w-16 lg:w-24">
          <Link to={`/search?q=${encodeURIComponent(b.split(" ")[0] ?? b)}&mall=true`} className="flex flex-col items-center gap-1 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full text-lg font-extrabold text-white transition-transform duration-200 hover:scale-110 lg:h-16 lg:w-16" style={{ background: `hsl(${HUES[i]} 75% 52%)` }}>
              {b.slice(0, 1)}
            </span>
            <span className="t-meta line-clamp-2 text-ink-900">{b}</span>
          </Link>
        </RailItem>
      ))}
    </HorizontalRail>
  );
}
