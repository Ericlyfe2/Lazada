// Runs a command with the variables from the repo-root .env loaded into its environment.
// Prisma's CLI and the seed only auto-load .env from their own folder, but ours lives at the
// repo root; this bridges that without copying the file or exposing its contents.
// Usage: node scripts/with-env.mjs <command...>
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// dotenv is a dependency of @lazaada/api, not of the root; resolve it from there.
const require = createRequire(resolve(root, "packages/api/package.json"));
const dotenv = require("dotenv");
const envPath = resolve(root, ".env");
const loaded = dotenv.config({ path: envPath, quiet: true });
if (process.env.WITH_ENV_DEBUG) {
  const err = loaded.error ? `load error: ${loaded.error.code ?? loaded.error.message}` : "loaded ok";
  const has = process.env.DATABASE_URL ? `DATABASE_URL present (len ${process.env.DATABASE_URL.length})` : "DATABASE_URL MISSING";
  console.error(`[with-env] ${envPath} -> ${err}; ${has}`);
}

const cmd = process.argv.slice(2).join(" ");
if (!cmd) {
  console.error("with-env: no command given");
  process.exit(2);
}
try {
  execSync(cmd, { stdio: "inherit", env: process.env, cwd: root });
} catch (err) {
  process.exit(typeof err?.status === "number" ? err.status : 1);
}
