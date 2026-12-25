/**
 * Products a visitor who is not signed in has opened, kept for this browser tab only. A member's list lives in the database
 * under their account (see /me/recently-viewed), so neither list can show up as the other's.
 */
const KEY = "lazaada:seen";
const KEEP = 24;

// Older versions kept one list per device, shared by everyone who signed in on it. Nobody can say whose it was, so it goes.
try { localStorage.removeItem("recent"); } catch { /* storage can be blocked */ }

export function guestViews(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, KEEP) : [];
  } catch {
    return [];
  }
}

export function addGuestView(slug: string): void {
  try { sessionStorage.setItem(KEY, JSON.stringify([slug, ...guestViews().filter((s) => s !== slug)].slice(0, KEEP))); } catch { /* storage can be blocked */ }
}

export function clearGuestViews(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* storage can be blocked */ }
}
