import { existsSync } from "node:fs";
import { resolve } from "node:path";
import express, { type Express } from "express";

/** Built web app: WEB_DIST, else the sibling package's dist, else ./public (Vercel build output). */
function findWebDir(): string | null {
  const candidates = [process.env["WEB_DIST"], resolve(process.cwd(), "public"), resolve(process.cwd(), "packages/api/public"), resolve(process.cwd(), "../web/dist"), resolve(process.cwd(), "packages/web/dist")];
  return candidates.find((p): p is string => Boolean(p) && existsSync(resolve(p as string, "index.html"))) ?? null;
}

/** Serve the built SPA from the same server as the API: one deployable, one origin. */
export function mountWeb(app: Express): void {
  const dir = findWebDir();
  if (!dir) return;
  // Hashed asset files never change; index.html must always revalidate.
  app.use("/assets", express.static(resolve(dir, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
  app.use(express.static(dir, { index: false, maxAge: 0 }));
  app.get(/^\/(?!api\/).*/, (_req, res) => void res.sendFile(resolve(dir, "index.html")));
}
