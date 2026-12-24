/** Renames the old Ghana shops and product names to the US ones the seed uses: `tsx src/scripts/renameToUs.ts [--dry-run] [--remote]`. Safe to run twice. */
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { prisma } from "../db/prisma.js";
import { bumpFeedVersion, redis } from "../db/redis.js";
import { renameToUs } from "../db/usNames.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const remote = args.includes("--remote");
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env["DATABASE_URL"] ?? "");
if (args.some((a) => a !== "--dry-run" && a !== "--remote") || (!local && !remote)) {
  console.error("Usage: renameToUs.ts [--dry-run] [--remote]. DATABASE_URL must be local unless --remote is given.");
  process.exit(2);
}
try {
  const r = await renameToUs(prisma, { dryRun });
  if (!dryRun) await bumpFeedVersion(); // cached home and product lists would otherwise keep the old names for a while
  console.log(`${dryRun ? "DRY RUN, nothing kept. " : ""}${local ? "Local" : "Remote"} database: ${r.shops} shops renamed, ${r.cities} other shop cities, ${r.titles} titles, ${r.slugs} product links, ${r.descriptions} descriptions, ${r.photos} products' photos.`);
  if (r.leftOver.length) console.log(`Still mentions Ghana (${r.leftOver.length}):\n  ${r.leftOver.join("\n  ")}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  redis.disconnect(); // an open cache connection would keep the script running after it is done
}
