// Vercel entry point. The server is pre-bundled (see the `bundle` script) so the function never has to
// compile TypeScript or the workspace package at runtime; only prisma and argon2 stay external.
// It is loaded lazily so a startup failure becomes a readable 500 response instead of an opaque
// FUNCTION_INVOCATION_FAILED.
import type { IncomingMessage, ServerResponse } from "node:http";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let loaded: Promise<Handler> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    loaded ??= import("../dist/server.cjs").then((m) => ((m as { default?: Handler }).default ?? (m as unknown as Handler)));
    (await loaded)(req, res);
  } catch (err) {
    loaded = undefined;
    console.error("[startup] failed to load server bundle:", err);
    res.statusCode = 500;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: { code: "STARTUP_FAILED", message: (err instanceof Error ? err.message : String(err)).slice(0, 600) } }));
  }
}
