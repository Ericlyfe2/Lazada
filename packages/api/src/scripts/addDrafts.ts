/** Adds one of our prepared lists to a shop as drafts: `tsx src/scripts/addDrafts.ts jewellery|electronics|gaming|phones|gadgets <shop-slug> [--remote]`. */
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { addDrafts } from "../db/drafts.js";
import { ELECTRONICS } from "../db/electronics.js";
import { GADGETS } from "../db/gadgets.js";
import { GAMING, setUpGaming } from "../db/gaming.js";
import { demoPhotoUrls } from "../db/demoPhotos.js";
import { jewelleryDrafts } from "../db/jewellery.js";
import { PHONES } from "../db/phones.js";
import { prisma } from "../db/prisma.js";
import { bumpFeedVersion, redis } from "../db/redis.js";

const [list, shop, flag] = process.argv.slice(2);
const items = list === "jewellery" ? jewelleryDrafts() : list === "electronics" ? ELECTRONICS : list === "gaming" ? GAMING : list === "phones" ? PHONES : list === "gadgets" ? GADGETS : null;
if (!items || !shop || (flag !== undefined && flag !== "--remote")) {
  console.error("Usage: addDrafts.ts jewellery|electronics|gaming|phones|gadgets <shop-slug> [--remote]");
  process.exit(2);
}
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env["DATABASE_URL"] ?? "");
if (!local && flag !== "--remote") {
  console.error("DATABASE_URL is not a local database. Add --remote if you mean to change it.");
  process.exit(2);
}
try {
  // Consoles live under Gaming, so the category has to exist before either list goes in.
  if (list === "gaming" || list === "electronics") {
    const { moved } = await setUpGaming(prisma, demoPhotoUrls("dualsense-white", 0)[0] ?? null);
    if (moved) console.log(`Moved ${moved} PlayStations into Gaming.`);
  }
  const { added, skipped, photoed } = await addDrafts(prisma, shop, items);
  console.log(`${local ? "Local" : "Remote"} database: added ${added.length} drafts, left ${skipped.length} already there, gave ${photoed.length} of those their photo.`);
  for (const t of photoed) console.log(`  photo added: ${t}`);
  if (photoed.length) await bumpFeedVersion(); // cached home and product lists would otherwise keep "No photo yet" for a while
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  redis.disconnect(); // an open cache connection would keep the script running after it is done
}
