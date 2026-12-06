import { useEffect } from "react";

const SELECTOR = "main section, main article, main li[data-reveal], [data-reveal]";

/**
 * Site-wide scroll animation: anything that starts below the fold fades and slides up as it scrolls into view.
 * Elements already on screen are left alone, so first paint (and LCP) is never delayed. Uses only opacity and
 * transform, so it cannot cause layout shift. Does nothing for reduced-motion users.
 */
export function ScrollReveal() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;

    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          (e.target as HTMLElement).classList.add("reveal-in");
          io.unobserve(e.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.06 },
    );

    const seen = new WeakSet<Element>();
    const scan = (root: ParentNode) => {
      root.querySelectorAll<HTMLElement>(SELECTOR).forEach((el, i) => {
        if (seen.has(el)) return;
        seen.add(el);
        if (el.getBoundingClientRect().top < window.innerHeight) return; // already visible: don't animate
        el.classList.add("reveal");
        el.style.transitionDelay = `${(i % 4) * 60}ms`;
        io.observe(el);
      });
    };

    scan(document);
    const mo = new MutationObserver(() => scan(document));
    mo.observe(document.body, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      io.disconnect();
    };
  }, []);

  return null;
}
