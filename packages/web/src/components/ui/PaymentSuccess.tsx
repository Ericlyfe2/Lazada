/**
 * An animated "payment went through" confirmation: a ring draws itself, a tick draws inside it, and a soft pulse
 * rings out once. Pure CSS/SVG — no animation library. It honours `prefers-reduced-motion` (the final state shows
 * instantly, with no motion) via the design tokens in styles/tokens.css.
 *
 * The drawing is decorative (`aria-hidden`); the wrapper carries `role="status"` so assistive tech announces the
 * text, not the shapes.
 */

interface PaymentSuccessProps {
  /** The headline under the tick. */
  title?: string;
  /** An optional supporting line. */
  subtitle?: string;
  /** Diameter of the tick badge in pixels. */
  size?: number;
  className?: string;
  /**
   * Render only the drawn tick, with no text and no live region. Use this when the surrounding element already
   * carries the announcement (e.g. a page heading), so assistive tech is not told the same thing twice.
   */
  decorative?: boolean;
}

export function PaymentSuccess({ title = "Payment went through", subtitle, size = 96, className = "", decorative = false }: PaymentSuccessProps) {
  const live = !decorative;
  return (
    <div
      className={`flex flex-col items-center gap-3 ${className}`}
      {...(live ? { role: "status" as const, "aria-live": "polite" as const } : {})}
      data-testid="payment-success"
    >
      <svg className="pay-ok-svg" viewBox="0 0 120 120" style={{ "--pay-size": `${size}px` } as React.CSSProperties} aria-hidden="true">
        <circle className="pay-ok-burst" cx="60" cy="60" r="54" />
        <g className="pay-ok-disc">
          <circle cx="60" cy="60" r="54" fill="var(--accent-green)" opacity="0.12" />
          <circle className="pay-ok-ring" cx="60" cy="60" r="54" />
          <path className="pay-ok-check" d="M38 62 L53 78 L84 44" />
        </g>
      </svg>
      {!decorative && title ? <p className="t-display text-accent-green">{title}</p> : null}
      {!decorative && subtitle ? <p className="t-body text-ink-600">{subtitle}</p> : null}
    </div>
  );
}
