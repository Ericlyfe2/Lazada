import type { Express, Request, RequestHandler } from "express";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";

/** Pages that exist for a person, not a crawler: nothing here is useful in a search result. */
const PRIVATE = ["/admin", "/api/", "/cart", "/checkout", "/account", "/orders", "/wishlist", "/rewards", "/vouchers", "/sell", "/login", "/register", "/forgot-password", "/reset-password", "/verify-email", "/auth/"];
const MAX_PRODUCT_URLS = 10_000;

/** The public address crawlers should use: APP_ORIGIN when set, else the address this request came to. */
export function originOf(req: Request): string {
  return (env.APP_ORIGIN ?? `${req.protocol}://${req.get("host") ?? "localhost"}`).replace(/\/$/, "");
}

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export const robots: RequestHandler = (req, res) => {
  res
    .type("text/plain")
    .set("Cache-Control", "public, max-age=3600")
    .send(["User-agent: *", ...PRIVATE.map((p) => `Disallow: ${p}`), "", `Sitemap: ${originOf(req)}/sitemap.xml`, ""].join("\n"));
};

/** Products that can really be bought (on sale, from an approved shop), newest first, plus the category and static pages. */
export const sitemap: RequestHandler = async (req, res) => {
  const base = originOf(req);
  const [products, categories] = await Promise.all([
    prisma.product.findMany({ where: { status: "ACTIVE", seller: { status: "APPROVED" } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: MAX_PRODUCT_URLS, select: { slug: true, createdAt: true } }),
    prisma.category.findMany({ select: { slug: true } }),
  ]);
  const urls = [
    ...["/", "/mall", "/search"].map((p) => `<url><loc>${xml(base + p)}</loc></url>`),
    ...categories.map((c) => `<url><loc>${xml(`${base}/c/${encodeURIComponent(c.slug)}`)}</loc></url>`),
    ...products.map((p) => `<url><loc>${xml(`${base}/p/${encodeURIComponent(p.slug)}`)}</loc><lastmod>${p.createdAt.toISOString().slice(0, 10)}</lastmod></url>`),
  ];
  res.type("application/xml").set("Cache-Control", "public, max-age=3600").send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`);
};

/**
 * A request for a dotfile or a file-like path (`/.env`, `/wp-login.php`, `/x.map`) that no real file answered is not an
 * app page. Without this the shop answers "200 OK" with the page for every such probe, which scanners report as a leak
 * and search engines index as a page.
 */
export const refuseFileProbes: RequestHandler = (req, res, next) => {
  if (/(^|\/)\.[^/]/.test(req.path) || /\.[a-z0-9]{1,8}$/i.test(req.path)) {
    res.status(404).type("text/plain").send("Not found");
    return;
  }
  next();
};

export function mountCrawlerFiles(app: Express): void {
  app.get("/robots.txt", robots);
  app.get("/sitemap.xml", sitemap);
}
