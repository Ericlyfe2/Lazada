import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import express, { type Express, type RequestHandler } from "express";
import { contentSecurityPolicy } from "../middleware/securityHeaders.js";
import { mountCrawlerFiles, refuseFileProbes } from "./seo.js";

/** Built web app: WEB_DIST, else the sibling package's dist, else ./public (Vercel build output). */
function findWebDir(): string | null {
  const candidates = [process.env["WEB_DIST"], resolve(process.cwd(), "public"), resolve(process.cwd(), "packages/api/public"), resolve(process.cwd(), "../web/dist"), resolve(process.cwd(), "packages/web/dist")];
  return candidates.find((p): p is string => Boolean(p) && existsSync(resolve(p as string, "index.html"))) ?? null;
}

/** Serve the built SPA from the same server as the API: one deployable, one origin. */
export function mountWeb(app: Express): void {
  const dir = findWebDir();
  if (!dir) return;
  // Sent from memory so its ETag comes from the content. A file ETag is only size and date, and hosts give every
  // build the same date: browsers then get "304 Not Modified" and keep a page pointing at deleted assets.
  const page: RequestHandler = async (_req, res) => {
    const html = await readFile(resolve(dir, "index.html"));
    res.set({ "Cache-Control": "no-cache", "Content-Security-Policy": contentSecurityPolicy(html.toString("utf8")) }).type("html").send(html);
  };
  mountCrawlerFiles(app);
  // Hashed asset files never change.
  app.use("/assets", express.static(resolve(dir, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
  app.get("/index.html", page);
  app.use(express.static(dir, { index: false, maxAge: 0 }));
  app.get(/^\/(?!api\/).*/, refuseFileProbes, page);
}
