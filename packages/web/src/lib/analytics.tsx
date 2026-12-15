import { Analytics, type BeforeSendEvent } from "@vercel/analytics/react";

/** A record's own id in a path (an order, an invoice, a shop). */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The address as Vercel may see it. Query strings and fragments are dropped, because sign-in, password-reset and payment
 * links carry codes and references there, and record ids become ":id", so pages are counted without saying whose they were.
 * Product and category names stay: they are what the counts are for.
 */
export function scrubUrl(url: string): string {
  const u = new URL(url);
  const path = u.pathname.split("/").map((part) => (ID.test(part) ? ":id" : part)).join("/");
  return `${u.origin}${path}`;
}

const scrub = (event: BeforeSendEvent): BeforeSendEvent => ({ ...event, url: scrubUrl(event.url) });

/**
 * Vercel Web Analytics: page views, without cookies. Only in the built site, where the script is served by this site
 * itself; in development and tests the package would fetch a debug script from another host instead.
 */
export function SiteAnalytics() {
  return import.meta.env.PROD ? <Analytics beforeSend={scrub} /> : null;
}
