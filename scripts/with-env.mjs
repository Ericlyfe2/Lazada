// Runs a command with the variables from the repo-root .env loaded into its environment.
// Prisma's CLI and the seed only auto-load .env from their own folder, but ours lives at the
// repo root; this bridges that without copying the file or exposing its contents.
// Usage: node scripts/with-env.mjs <command...>
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { URL, fileURLToPath } from "node:url";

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

// Migrations need Neon's DIRECT endpoint, not the pooled one (PgBouncer does not support the advisory
// locks Prisma migrate uses). With WITH_ENV_DEPOOL=1: drop the "-pooler" host suffix, require SSL, give a
// generous connect timeout (free-tier computes wake slowly), and drop channel_binding (Prisma's engine does
// not support it). All done inside the process, so the connection string is never printed or exposed.
if (process.env.WITH_ENV_DEPOOL && process.env.DATABASE_URL) {
  try {
    const u = new URL(process.env.DATABASE_URL.replace(/-pooler(\.[^@/]*neon\.tech)/i, "$1"));
    u.searchParams.delete("channel_binding");
    u.searchParams.set("sslmode", "require");
    if (!u.searchParams.has("connect_timeout")) u.searchParams.set("connect_timeout", "30");
    process.env.DATABASE_URL = u.toString();
  } catch {
    process.env.DATABASE_URL = process.env.DATABASE_URL.replace(/-pooler(\.[^@/]*neon\.tech)/i, "$1");
  }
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
