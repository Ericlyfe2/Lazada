import type { ReactNode } from "react";
import { Link } from "react-router";
import { HeroFx } from "../../components/ui/HeroFx";

/** Shared split-screen shell for every account screen. */
export function AuthLayout({
  eyebrow,
  title,
  subtitle,
  children,
  footer,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="min-h-[calc(100vh-56px)] bg-surface md:min-h-0">
      <div className="mx-auto grid w-full max-w-6xl md:grid-cols-[1.02fr_1fr]">
        <aside
          className="fx-hero relative hidden min-h-[660px] flex-col justify-between overflow-hidden p-10 text-white md:flex"
          style={{
            background:
              "radial-gradient(120% 95% at 8% 0%, #ff5da2 0%, #d5005f 36%, #6d0a33 72%, #1a1a1a 100%)",
          }}
        >
          <HeroFx />
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-lg font-black text-pink">L</span>
            <span className="text-xl font-bold tracking-tight">Lazaada</span>
          </Link>

          <div className="max-w-sm">
            <p className="t-meta font-semibold uppercase tracking-[0.22em] text-white/65">Ghana&apos;s marketplace</p>
            <h2 className="mt-3 text-[34px] font-bold leading-[1.15]">
              Shop with confidence.
              <br />
              Pay in your currency.
            </h2>
            <p className="mt-4 t-body leading-6 text-white/80">
              One account for orders, wishlists and seller tools. Prices settle in cedis, with USD and GBP shown at
              today&apos;s rate.
            </p>
            <ul className="mt-6 space-y-3">
              {[
                "Buyer protection on every order",
                "Mobile Money and Cash on Delivery",
                "Verified shops across Ghana",
              ].map((line) => (
                <li key={line} className="flex items-center gap-3 t-body text-white/90">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/15">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </span>
                  {line}
                </li>
              ))}
            </ul>
          </div>

          <figure className="rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur-sm">
            <blockquote className="t-body text-white/90">
              &ldquo;Ordered on Monday, delivered in Accra on Wednesday. Paying with MoMo took seconds.&rdquo;
            </blockquote>
            <figcaption className="mt-2 t-meta text-white/65">Ama M. &middot; Verified buyer</figcaption>
          </figure>
        </aside>

        <main className="flex flex-col px-4 py-7 sm:px-8 md:justify-center md:px-10 md:py-12">
          <Link to="/" className="mb-6 flex items-center gap-2 md:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-pink text-base font-black text-white">L</span>
            <span className="t-title font-bold">Lazaada</span>
          </Link>

          <div className="auth-rise mx-auto w-full max-w-md">
            {eyebrow ? <p className="t-meta font-semibold uppercase tracking-[0.16em] text-pink">{eyebrow}</p> : null}
            <h1 className="mt-1 text-[26px] font-bold leading-8 tracking-tight text-ink-900 md:text-[30px] md:leading-9">{title}</h1>
            <p className="mt-1.5 t-body text-ink-600">{subtitle}</p>

            <div className="mt-6 rounded-2xl border border-hairline bg-surface p-5 shadow-[0_24px_60px_-32px_rgba(26,26,26,0.45)] sm:p-6">
              {children}
            </div>

            {footer ? <div className="mt-5 text-center t-body text-ink-600">{footer}</div> : null}

            <p className="mt-6 text-center t-meta text-ink-400">
              By continuing you agree to our{" "}
              <Link to="/terms" className="underline hover:text-ink-600">Terms</Link> and{" "}
              <Link to="/privacy" className="underline hover:text-ink-600">Privacy Policy</Link>.
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
