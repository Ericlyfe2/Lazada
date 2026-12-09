import type { HTMLAttributes, ReactNode } from "react";
import { Link } from "react-router";

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: { label: string; to: string } | { label: string; onClick: () => void } }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-pink-soft text-3xl" aria-hidden="true">🛍️</div>
      <p className="t-body text-ink-600">{title}</p>
      {body ? <p className="t-meta text-ink-600">{body}</p> : null}
      {action ? (
        "to" in action ? (
          <Link to={action.to} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">{action.label}</Link>
        ) : (
          <button type="button" onClick={action.onClick} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white">{action.label}</button>
        )
      ) : null}
    </div>
  );
}

export function ErrorCard({ message = "Something went wrong.", onRetry }: { message?: string; onRetry: () => void }) {
  return (
    <div role="alert" className="m-3 flex flex-col items-center gap-2 rounded-card border border-hairline bg-surface p-4 text-center">
      <p className="t-body text-ink-600">{message}</p>
      <button type="button" onClick={onRetry} className="rounded-pill border border-pink px-4 py-1.5 t-body font-semibold text-pink">Retry</button>
    </div>
  );
}

export function SkeletonCard() {
  return (
    <div className="mb-2 break-inside-avoid overflow-hidden rounded-card bg-surface" aria-hidden="true">
      <div className="skeleton aspect-square w-full" />
      <div className="space-y-2 p-2">
        <div className="skeleton h-3.5 w-full rounded" />
        <div className="skeleton h-3.5 w-2/3 rounded" />
        <div className="skeleton h-5 w-1/2 rounded" />
        <div className="skeleton h-3 w-1/3 rounded" />
      </div>
    </div>
  );
}

export function Section({
  children,
  className = "",
  ...rest
}: { children: ReactNode; className?: string } & Omit<HTMLAttributes<HTMLElement>, "children" | "className">) {
  // data-* and aria-* attributes (test ids, live regions) reach the element instead of being dropped
  return <section className={`relative mb-2 bg-surface ${className}`} {...rest}>{children}</section>;
}
