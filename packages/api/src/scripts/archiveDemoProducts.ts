/**
 * Takes the demo generator's made-up items off sale: `tsx src/scripts/archiveDemoProducts.ts [--apply] [--remote] [--backup=<file>]`.
 * Without --apply it only counts. Archiving keeps every row, so orders, reviews and wishlists that point at these items stay intact;
 * checkout already refuses archived items. Undo: set the ids in the backup file back to ACTIVE. Safe to run twice.
 */
import { writeFileSync } from "node:fs";
import "../config/env.js"; // loads .env before anything reads DATABASE_URL
import { prisma } from "../db/prisma.js";
import { bumpFeedVersion, redis } from "../db/redis.js";
import { DEMO_PRODUCT } from "../modules/sourcing/audit.js";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const remote = args.includes("--remote");
const backup = args.find((a) => a.startsWith("--backup="))?.slice("--backup=".length);
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env["DATABASE_URL"] ?? "");
if (args.some((a) => a !== "--apply" && a !== "--remote" && !a.startsWith("--backup=")) || (!local && !remote) || (apply && !backup)) {
  console.error("Usage: archiveDemoProducts.ts [--apply --backup=<file>] [--remote]. DATABASE_URL must be local unless --remote is given.");
  process.exit(2);
}

try {
  const rows = await prisma.product.findMany({ where: { status: "ACTIVE", ...DEMO_PRODUCT }, select: { id: true, slug: true }, orderBy: { slug: "asc" } });
  const ids = rows.map((r) => r.id);
  const [withOrders, inCarts, inWishlists, realLeft] = await Promise.all([
    prisma.product.count({ where: { id: { in: ids }, orderItems: { some: {} } } }),
    prisma.cartItem.count({ where: { variant: { productId: { in: ids } } } }),
    prisma.wishlistItem.count({ where: { productId: { in: ids } } }),
    prisma.product.count({ where: { status: "ACTIVE", NOT: DEMO_PRODUCT } }),
  ]);
  console.log(`${local ? "Local" : "Remote"} database: ${ids.length} demo items on sale (${withOrders} in past orders, ${inCarts} cart lines, ${inWishlists} wishlist saves). ${realLeft} real items stay on sale.`);
  if (apply && ids.length > 0) {
    writeFileSync(backup!, JSON.stringify({ archivedAt: new Date().toISOString(), previousStatus: "ACTIVE", products: rows }, null, 2));
    const done = await prisma.$transaction(async (tx) => {
      const r = await tx.product.updateMany({ where: { id: { in: ids }, status: "ACTIVE" }, data: { status: "ARCHIVED" } });
      await tx.adminAction.create({
        data: { actorId: "script:archiveDemoProducts", actorRole: "SYSTEM", action: "SCRIPT archive demo products", entityType: "products", changes: { status: "ARCHIVED", count: r.count, ids }, before: { status: "ACTIVE" }, status: 200 },
      });
      return r.count;
    });
    await bumpFeedVersion(); // cached home and category lists would otherwise keep showing them for a while
    console.log(`Archived ${done}. Backup of the ids: ${backup}`);
  } else if (!apply) {
    console.log("Dry run: nothing changed. Add --apply --backup=<file> to archive them.");
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  redis.disconnect();
}
