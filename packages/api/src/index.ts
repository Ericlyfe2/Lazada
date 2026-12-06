// Vercel entry point. Vercel's Express builder requires the entry file to import express and export an app.
// This thin app forwards everything to the pre-bundled server (see the `bundle` script), so the function
// never has to compile TypeScript or the workspace package at runtime; only prisma and argon2 stay external.
// The bundle is loaded lazily so a startup failure becomes a readable 500 instead of FUNCTION_INVOCATION_FAILED.
import express from "express";
import type { IncomingMessage, ServerResponse } from "node:http";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let loaded: Promise<Handler> | undefined;

const app = express();
app.disable("x-powered-by");
app.use(async (req, res) => {
  try {
    loaded ??= import("../dist/server.cjs").then((m) => ((m as { default?: Handler }).default ?? (m as unknown as Handler)));
    (await loaded)(req, res);
  } catch (err) {
    loaded = undefined;
    console.error("[startup] failed to load server bundle:", err);
    res.status(500).json({ error: { code: "STARTUP_FAILED", message: (err instanceof Error ? err.message : String(err)).slice(0, 600) } });
  }
});

export default app;
