// Vercel entry point. The server is pre-bundled (see the `bundle` script) so the function never has to
// compile TypeScript or the workspace package at runtime; only prisma and argon2 stay external.
import app from "../dist/server.cjs";

export default app;
