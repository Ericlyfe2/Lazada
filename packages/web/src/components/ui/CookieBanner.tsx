import { useEffect, useState } from "react";
import { Link } from "react-router";

const KEY = "laz.cookie-consent";

/**
 * A one-time cookie notice. Lazaada uses only strictly-necessary cookies (guest cart, session) and a few
 * preference flags, so this is a short acknowledgement rather than a consent gate — there is no tracking to opt
 * out of. The dismissal is remembered in local storage so it never shows again.
 */
export function CookieBanner() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    try {
      setShow(localStorage.getItem(KEY) !== "1");
    } catch {
      /* storage blocked — do not nag */
    }
  }, []);

  if (!show) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* ignore */
    }
    setShow(false);
  };

  return (
    <div
      role="region"
      aria-label="Cookie notice"
      // above the floating Help button (z-50), which would otherwise sit on "Got it"
      className="fixed inset-x-0 bottom-16 z-[60] mx-auto w-full max-w-[430px] px-3 md:bottom-4 md:max-w-xl"
    >
      <div className="flex flex-col gap-2 rounded-card border border-hairline bg-ink-900 px-4 py-3 text-white shadow-lg sm:flex-row sm:items-center sm:justify-between">
        <p className="t-meta leading-5">
          We use only the cookies Lazaada needs to keep your cart and sign-in working.{" "}
          <Link to="/cookies" className="font-semibold text-pink-soft underline underline-offset-2">
            Cookie Policy
          </Link>
        </p>
        <button
          type="button"
          onClick={dismiss}
          className="shrink-0 self-end rounded-pill bg-pink px-5 py-1.5 t-body font-semibold text-white sm:self-auto"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
