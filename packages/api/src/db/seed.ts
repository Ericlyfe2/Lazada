import { parseScaledRate } from "@lazaada/shared";
import { prisma } from "./prisma.js";
import { recordRate } from "../modules/currency/service.js";
import { CATEGORIES, SELLERS, generateProducts, rng, slugify } from "./catalog.js";
import { categoryIconUrl } from "./demoPhotos.js";

const rand = rng(20261206);
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const PER_CATEGORY = 125; // 8 categories x 125 = 1000 products

/** The seed deletes every user, order and product, then fills the shop with made-up demo items: local databases only. */
function assertLocalDatabase(): void {
  let host = "";
  try {
    host = new URL(process.env["DATABASE_URL"] ?? "").hostname;
  } catch {
    // an unparsable URL is refused below
  }
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) {
    throw new Error(`Refusing to seed ${host || "an unknown database"}: the seed wipes all data and adds demo products, so it only runs against localhost.`);
  }
}

async function main() {
  assertLocalDatabase();
  // wipe in FK-safe order (rates are an append-only ledger in prod; dev seed resets it)
  await prisma.$transaction([
    prisma.wishlistItem.deleteMany(), prisma.review.deleteMany(), prisma.orderItem.deleteMany(), prisma.order.deleteMany(),
    prisma.cartItem.deleteMany(), prisma.cart.deleteMany(), prisma.address.deleteMany(), prisma.productVariant.deleteMany(),
    prisma.productImage.deleteMany(), prisma.product.deleteMany(), prisma.seller.deleteMany(), prisma.category.deleteMany(),
    prisma.fxRate.deleteMany(), prisma.refreshToken.deleteMany(), prisma.walletTransaction.deleteMany(), prisma.walletRequest.deleteMany(), prisma.walletDeposit.deleteMany(), prisma.user.deleteMany(),
  ]);

  const cats = await Promise.all(
    CATEGORIES.map((c, i) => prisma.category.create({ data: { name: c.name, slug: c.slug, sort: i, iconUrl: categoryIconUrl(c.slug) } })),
  );
  // the other groups of the catalogue plan start empty: nothing is generated into them
  await prisma.category.createMany({ data: [["Electronics", "electronics"], ["Computers", "computers"], ["Shoes", "shoes"], ["Furniture & Decor", "furniture-decor"], ["Baby & Children", "baby-children"], ["Watches & Jewellery", "watches-jewellery"], ["Automotive", "automotive"], ["Other", "other"], ["Gaming", "gaming"]].map(([name, slug], i) => ({ name: name!, slug: slug!, sort: 100 + i })) });
  const sellers = await Promise.all(
    SELLERS.map((s) =>
      prisma.seller.create({
        data: { name: s.name, slug: slugify(s.name), city: s.city, isMall: s.isMall, rating: (4 + rand()).toFixed(1), logoUrl: `https://picsum.photos/seed/seller-${slugify(s.name)}/120/120` },
      }),
    ),
  );
  const n = await generateProducts(prisma, { perCategory: PER_CATEGORY, rand, tag: "s" });

  // 30 days of FX history; newest row is "now" so rates are fresh
  const day = 86_400_000;
  let ghs = 1_222_000_000n, gbp = 79_000_000n;
  const rows = [];
  for (let d = 30; d >= 0; d--) {
    ghs += BigInt(between(-6_000_000, 6_000_000)); gbp += BigInt(between(-400_000, 400_000));
    const fetchedAt = new Date(Date.now() - d * day);
    rows.push({ base: "USD" as const, quote: "GHS" as const, rateScaled: ghs, source: "seed", fetchedAt });
    rows.push({ base: "USD" as const, quote: "GBP" as const, rateScaled: gbp, source: "seed", fetchedAt });
  }
  await prisma.fxRate.createMany({ data: rows });
  await recordRate("GHS", parseScaledRate("12.22"), "seed");
  await recordRate("GBP", parseScaledRate("0.79"), "seed");

  console.log(`Seeded ${cats.length} categories, ${sellers.length} sellers, ${n} products, ${rows.length + 2} fx rows.`);
}

main()
  .then(() => prisma.$disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error("Seed failed:", err);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
