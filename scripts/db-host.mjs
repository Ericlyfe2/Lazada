// Prints a one-way fingerprint of the DATABASE_URL host, to confirm WHICH database is targeted without
// ever exposing the connection string or password. Run via with-env.mjs so the root .env is loaded:
//   node scripts/with-env.mjs node scripts/db-host.mjs
import { createHash } from "node:crypto";
import { URL } from "node:url";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
try {
  const u = new URL(url);
  // A SHA-256 of the hostname: reveals nothing about the password, but is stable per endpoint so two
  // runs can be compared. The pooled and direct hosts of one branch differ only by the -pooler suffix,
  // which we strip first so a branch fingerprints the same either way.
  const host = u.hostname.replace(/-pooler(\.[^.]*\.neon\.tech)$/i, "$1");
  const fingerprint = createHash("sha256").update(host).digest("hex").slice(0, 16);
  console.log(JSON.stringify({ hostFingerprint: fingerprint }));
} catch {
  console.error("DATABASE_URL is not a valid URL");
  process.exit(1);
}
