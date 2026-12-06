import argon2 from "argon2";
import { parseScaledRate } from "@lazaada/shared";
import { prisma } from "./prisma.js";
import { recordRate } from "../modules/currency/service.js";
import { CATEGORIES, SELLERS, generateProducts, rng, slugify } from "./catalog.js";

const rand = rng(20261206);
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const PER_CATEGORY = 125; // 8 categories x 125 = 1000 products

async function main() {
  // wipe in FK-safe order (rates are an append-only ledger in prod; dev seed resets it)
  await prisma.$transaction([
    prisma.wishlistItem.deleteMany(), prisma.review.deleteMany(), prisma.orderItem.deleteMany(), prisma.order.deleteMany(),
    prisma.cartItem.deleteMany(), prisma.cart.deleteMany(), prisma.address.deleteMany(), prisma.productVariant.deleteMany(),
    prisma.productImage.deleteMany(), prisma.product.deleteMany(), prisma.seller.deleteMany(), prisma.category.deleteMany(),
    prisma.fxRate.deleteMany(), prisma.refreshToken.deleteMany(), prisma.user.deleteMany(),
  ]);

  const cats = await Promise.all(
    CATEGORIES.map((c, i) => prisma.category.create({ data: { name: c.name, slug: c.slug, sort: i, iconUrl: `https://picsum.photos/seed/cat-${c.slug}/120/120` } })),
  );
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
  let usd = 8_180_000n, gbp = 6_460_000n;
  const rows = [];
  for (let d = 30; d >= 0; d--) {
    usd += BigInt(between(-40_000, 40_000)); gbp += BigInt(between(-30_000, 30_000));
    const fetchedAt = new Date(Date.now() - d * day);
    rows.push({ base: "GHS" as const, quote: "USD" as const, rateScaled: usd, source: "seed", fetchedAt });
    rows.push({ base: "GHS" as const, quote: "GBP" as const, rateScaled: gbp, source: "seed", fetchedAt });
  }
  await prisma.fxRate.createMany({ data: rows });
  await recordRate("USD", parseScaledRate("0.0818"), "seed");
  await recordRate("GBP", parseScaledRate("0.0646"), "seed");

  await prisma.user.create({
    data: { email: "demo@lazaada.test", passwordHash: await argon2.hash("Demo12345!", { type: argon2.argon2id }) },
  });
  await prisma.user.create({
    data: { email: "admin@lazaada.test", isAdmin: true, passwordHash: await argon2.hash("Admin12345!", { type: argon2.argon2id }) },
  });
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
