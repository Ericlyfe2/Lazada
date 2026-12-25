/** Reads every product photo that search by photo has not read yet: `tsx src/scripts/indexPhotos.ts [--remote]`. Adds rows to photo_vectors and changes nothing else. Safe to run twice. */
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { prisma } from "../db/prisma.js";
import { forgetUnused, index, indexPhotos } from "../modules/imageSearch/photoIndex.js";

const args = process.argv.slice(2);
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env["DATABASE_URL"] ?? "");
if (args.some((a) => a !== "--remote") || (!local && !args.includes("--remote"))) {
  console.error("Usage: indexPhotos.ts [--remote]. DATABASE_URL must be local unless --remote is given.");
  process.exit(2);
}
try {
  const forgotten = await forgetUnused();
  const { indexed, failed } = await indexPhotos({ limit: 100_000, budgetMs: 3_600_000, retry: true });
  console.log(`${local ? "Local" : "Remote"} database: ${indexed} photos read, ${failed} could not be read, ${forgotten} no longer used. ${(await index()).length} photos can be searched.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
