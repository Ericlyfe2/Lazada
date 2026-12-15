import { useEffect, useState } from "react";
import { Icon } from "./Icon";
import { SLOGAN } from "../../lib/contact";

/**
 * A short branded intro shown on the first load of the app: three steps of the shopping journey link together one
 * after another (browse → order → deliver), then collapse into the Lazaada badge, which pops in with a ring drawing
 * around it; the slogan then types itself out underneath before the whole thing fades away to reveal the site.
 *
 * Pure CSS/SVG keyframes (styles/tokens.css) plus a small typewriter timer — no animation library. It respects
 * prefers-reduced-motion (it does not show at all) and sits above the app only until it finishes, with no focusable
 * elements to trap. Mounted once at the app root, so it plays on a full load, never on in-app navigation.
 */

const LEAVE_AT = 3150;
const DONE_AT = 3550;
const SLOGAN_START = 1850;
const CHAR_MS = 38;
const SESSION_KEY = "laz.splash-seen";

const prefersReducedMotion = (): boolean => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

/**
 * Decide whether to play, once, in the useState initializer. Plays on the first load of a browser session and not
 * again until a new session (a new tab, or after the tab is closed). Skipped entirely for reduced-motion.
 */
const decidePlay = (): boolean => {
  // Never block automated browsers (e2e tests, crawlers) behind the intro.
  try {
    if (navigator.webdriver) return false;
  } catch {
    /* navigator unavailable */
  }
  if (prefersReducedMotion()) return false;
  try {
    if (sessionStorage.getItem(SESSION_KEY)) return false;
    sessionStorage.setItem(SESSION_KEY, "1");
    return true;
  } catch {
    return true; // storage blocked: can't dedupe, so just show it
  }
};

export function SplashScreen() {
  const [play] = useState(decidePlay);
  const [phase, setPhase] = useState<"play" | "leaving" | "done">(() => (play ? "play" : "done"));
  const [typed, setTyped] = useState(() => (play ? "" : SLOGAN));

  useEffect(() => {
    if (phase === "done") return;
    const timers: number[] = [];
    timers.push(window.setTimeout(() => setPhase("leaving"), LEAVE_AT));
    timers.push(window.setTimeout(() => setPhase("done"), DONE_AT));
    timers.push(
      window.setTimeout(() => {
        let i = 0;
        const typer = window.setInterval(() => {
          i += 1;
          setTyped(SLOGAN.slice(0, i));
          if (i >= SLOGAN.length) window.clearInterval(typer);
        }, CHAR_MS);
        timers.push(typer);
      }, SLOGAN_START),
    );
    return () => timers.forEach((t) => { window.clearTimeout(t); window.clearInterval(t); });
  }, []); // run once on mount

  if (phase === "done") return null;

  return (
    <div className={`splash ${phase === "leaving" ? "splash-out" : ""}`} role="status" aria-label="Loading Lazaada">
      <div className="splash-path" aria-hidden="true">
        <span className="splash-node n1"><Icon name="search" size={22} /></span>
        <span className="splash-link l1" />
        <span className="splash-node n2"><Icon name="cart" size={22} /></span>
        <span className="splash-link l2" />
        <span className="splash-node n3"><Icon name="truck" size={22} /></span>
      </div>
      <div className="splash-brand" aria-hidden="true">
        <div className="splash-badge">
          <svg className="splash-ring" viewBox="0 0 120 120">
            <circle cx="60" cy="60" r="54" />
          </svg>
          <span className="splash-logo">L</span>
        </div>
        <div className="splash-wordmark">
          <span className="splash-word">Lazaada</span>
          <span className="splash-slogan">
            {typed}
            <i className="splash-caret" />
          </span>
        </div>
      </div>
    </div>
  );
}
