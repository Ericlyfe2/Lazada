/** Records the price and picture research: `tsx src/scripts/recordResearch.ts [--remote] [--unpublish-unverified]`. */
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { prisma } from "../db/prisma.js";
import { bumpFeedVersion } from "../db/redis.js";
import { recordResearch } from "../db/research.js";

const flags = process.argv.slice(2);
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env["DATABASE_URL"] ?? "");
if (flags.some((f) => f !== "--remote" && f !== "--unpublish-unverified") || (!local && !flags.includes("--remote"))) {
  console.error("Usage: recordResearch.ts [--unpublish-unverified], plus --remote when DATABASE_URL is not a local database.");
  process.exit(2);
}
try {
  const r = await recordResearch(prisma, { unpublishUnverified: flags.includes("--unpublish-unverified") });
  await bumpFeedVersion();
  console.log(`${local ? "Local" : "Remote"} database: recorded ${r.recorded}, kept ${r.kept} existing, added ${r.pictures} pictures, took ${r.hidden} off sale, ${r.missing} items not found.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  process.exit(process.exitCode ?? 0);
}
