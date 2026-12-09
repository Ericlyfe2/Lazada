import type { ReactNode } from "react";
import { Link } from "react-router";
import { Icon } from "./Icon";

export function HorizontalRail({
  title,
  seeAllTo,
  seeAllLabel = "See all",
  right,
  wrap = true,
  spread = false,
  children,
}: {
  title?: ReactNode;
  seeAllTo?: string;
  seeAllLabel?: string;
  right?: ReactNode;
  /** on a laptop the items wrap into rows instead of scrolling sideways */
  wrap?: boolean;
  /** on a laptop, spread the items across the full width */
  spread?: boolean;
  children: ReactNode;
}) {
  return (
    <div>
      {title || seeAllTo ? (
        <div className="flex items-center justify-between px-3 pb-2 pt-3 lg:px-4 lg:pt-4">
          <h2 className="t-title flex items-center gap-2">{title}{right}</h2>
          {seeAllTo ? (
            <Link to={seeAllTo} className="t-meta flex items-center text-ink-600">{seeAllLabel}<Icon name="chevron" size={14} /></Link>
          ) : null}
        </div>
      ) : null}
      <div className={`no-scrollbar flex snap-x snap-mandatory scroll-px-3 gap-2 overflow-x-auto px-3 pb-3 pr-8 lg:px-4 lg:pb-4 lg:pr-4 lg:pt-3 ${wrap ? "lg:flex-wrap lg:gap-x-3 lg:gap-y-4 lg:overflow-visible" : ""} ${spread ? "lg:justify-between" : ""}`}>{children}</div>
    </div>
  );
}

export function RailItem({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`shrink-0 snap-start ${className}`}>{children}</div>;
}
