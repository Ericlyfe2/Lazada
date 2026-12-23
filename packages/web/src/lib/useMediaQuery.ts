import { useSyncExternalStore } from "react";

/** Whether a CSS media query matches now; re-renders when it starts or stops matching (rotation, window resize). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Phone width: below Tailwind's `md` (48rem), the same line the admin drawer and bottom bar use. */
export function usePhone(): boolean {
  return !useMediaQuery("(min-width: 48rem)");
}
