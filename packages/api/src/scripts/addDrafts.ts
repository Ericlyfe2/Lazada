/** Adds one of our prepared lists to a shop as drafts: `tsx src/scripts/addDrafts.ts jewellery|electronics <shop-slug> [--remote]`. */
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { addDrafts } from "../db/drafts.js";
import { ELECTRONICS } from "../db/electronics.js";
import { jewelleryDrafts } from "../db/jewellery.js";
import { prisma } from "../db/prisma.js";

const [list, shop, flag] = process.argv.slice(2);
const items = list === "jewellery" ? jewelleryDrafts() : list === "electronics" ? ELECTRONICS : null;
if (!items || !shop || (flag !== undefined && flag !== "--remote")) {
  console.error("Usage: addDrafts.ts jewellery|electronics <shop-slug> [--remote]");
  process.exit(2);
}
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env["DATABASE_URL"] ?? "");
if (!local && flag !== "--remote") {
  console.error("DATABASE_URL is not a local database. Add --remote if you mean to change it.");
  process.exit(2);
}
try {
  const { added, skipped } = await addDrafts(prisma, shop, items);
  console.log(`${local ? "Local" : "Remote"} database: added ${added.length} drafts, left ${skipped.length} already there.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
