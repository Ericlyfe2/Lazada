import argon2 from "argon2";
import { parseScaledRate } from "@lazaada/shared";
import { prisma } from "./prisma.js";
import { recordRate } from "../modules/currency/service.js";

// Deterministic RNG so reseeding gives the same catalogue.
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261206);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));


// [name, min pesewas, max pesewas]
type Noun = readonly [string, number, number];
const CATEGORIES: readonly { slug: string; name: string; nouns: readonly Noun[] }[] = [
  { slug: 'phones-tablets', name: 'Phones & Tablets', nouns: [['Smartphone 128GB', 120_000, 1_800_000], ['Android Tablet 10"', 90_000, 450_000], ['Power Bank 20000mAh', 9_000, 25_000], ['Wireless Earbuds', 6_000, 40_000], ['Phone Case', 800, 4_500], ['Fast Charger 65W', 3_500, 12_000]] },
  { slug: 'beauty', name: 'Beauty', nouns: [['Shea Butter 500g', 2_500, 9_000], ['Black Soap Bar', 800, 3_000], ['Hair Growth Oil', 3_500, 12_000], ['Face Serum 30ml', 6_000, 25_000], ['Lip Gloss Set', 2_000, 8_000], ['Eau de Parfum 50ml', 12_000, 45_000]] },
  { slug: 'appliances', name: 'Home Appliances', nouns: [['Standing Fan 16"', 25_000, 55_000], ['Electric Kettle 1.8L', 8_000, 22_000], ['Blender 1.5L', 15_000, 45_000], ['Rice Cooker 5L', 20_000, 60_000], ['Washing Machine Twin Tub', 180_000, 450_000], ['Gas Cooker 4 Burner', 90_000, 250_000]] },
  { slug: 'fashion', name: 'Fashion', nouns: [['Kente Print Shirt', 8_000, 30_000], ['Ankara Dress', 9_000, 40_000], ['Cargo Trousers', 7_000, 22_000], ['Running Sneakers', 15_000, 60_000], ['Leather Sandals', 6_000, 25_000], ['Cotton T-Shirt Pack', 4_500, 15_000]] },
  { slug: 'groceries', name: 'Groceries', nouns: [['Palm Oil 1L', 2_500, 6_000], ['Jollof Rice Spice Mix', 800, 2_500], ['Gari 5kg', 3_500, 9_000], ['Tom Brown Cereal 1kg', 2_500, 7_000], ['Cocoa Powder 500g', 3_000, 9_000], ['Sunflower Oil 3L', 9_000, 22_000]] },
  { slug: 'bags', name: 'Bags & Accessories', nouns: [['Leather Tote Bag', 12_000, 60_000], ['Crossbody Bag', 8_000, 35_000], ['Laptop Backpack', 9_000, 40_000], ['Beaded Necklace', 2_000, 9_000], ['Wrist Watch', 8_000, 80_000], ['Sunglasses', 3_000, 15_000]] },
  { slug: 'kitchen', name: 'Kitchen & Dining', nouns: [['Non-stick Pan 28cm', 6_000, 18_000], ['Cooking Pot Set', 15_000, 60_000], ['Food Flask 1L', 4_000, 12_000], ['Cutlery Set 24pc', 5_000, 20_000], ['Mortar and Pestle', 3_500, 12_000], ['Dinner Plate Set', 8_000, 30_000]] },
  { slug: 'sports', name: 'Sports & Stationery', nouns: [['Sketchbook B5', 1_200, 4_500], ['Football Size 5', 7_000, 25_000], ['Yoga Mat', 6_000, 18_000], ['Skipping Rope', 1_500, 5_000], ['Gel Pen Pack 12', 1_200, 3_500], ['Dumbbell Set 10kg', 15_000, 45_000]] },
];
const ADJ = ["Premium", "Original", "Classic", "Pro", "Everyday", "Deluxe", "Slim", "Heavy Duty", "Travel", "Smart"] as const;

const SELLERS = [
  { name: "Accra Mega Mall", city: "Accra", isMall: true },
  { name: "Kumasi Tech Hub", city: "Kumasi", isMall: true },
  { name: "Glow Ghana Official", city: "Accra", isMall: true },
  { name: "HomeStar Appliances", city: "Tema", isMall: true },
  { name: "Adinkra Fashion House", city: "Kumasi", isMall: false },
  { name: "Cape Coast Crafts", city: "Cape Coast", isMall: false },
  { name: "Takoradi Traders", city: "Takoradi", isMall: false },
  { name: "Northern Fresh Foods", city: "Tamale", isMall: false },
  { name: "Osu Beauty Bar", city: "Accra", isMall: false },
  { name: "Tema Gadget Store", city: "Tema", isMall: false },
  { name: "Kejetia Bags", city: "Kumasi", isMall: false },
  { name: "Sporty GH", city: "Accra", isMall: false },
] as const;

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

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
  const mall = sellers.filter((_, i) => SELLERS[i]?.isMall);

  let n = 0;
  for (const [ci, cat] of CATEGORIES.entries()) {
    const category = cats[ci];
    if (!category) continue;
    for (let k = 0; k < 15; k++) {
      n++;
      const noun = cat.nouns[k % cat.nouns.length] as Noun;
      const title = `${pick(ADJ)} ${noun[0]} ${k >= cat.nouns.length ? `#${k + 1}` : ""}`.trim();
      const slug = `${slugify(title)}-${n}`;
      // round to GH₵ 0.50 steps so prices look real
      const price = BigInt(Math.round(between(noun[1], noun[2]) / 50) * 50);
      const discounted = rand() < 0.4;
      const seller = rand() < 0.35 ? pick(mall) : pick(sellers);
      const p = await prisma.product.create({
        data: {
          sellerId: seller.id, categoryId: category.id, title, slug,
          description: `${title} from ${seller.name}. Genuine quality, shipped from ${seller.city}.`,
          priceMinor: price,
          compareAtMinor: discounted ? (price * BigInt(100 + between(8, 45))) / 100n : null,
          rating: (3.8 + rand() * 1.2).toFixed(1),
          soldCount: Math.floor(Math.pow(rand(), 2.2) * 12000),
          freeShipping: rand() < 0.6,
          coinEligible: rand() < 0.45,
          images: { create: [0, 1, 2].map((i) => ({ url: `https://picsum.photos/seed/${slug}-${i}/600/600`, sort: i })) },
          variants: {
            create: [
              { name: "Default", sku: `SKU-${n}-A`, priceDeltaMinor: 0n, stock: between(5, 200) },
              { name: "Premium", sku: `SKU-${n}-B`, priceDeltaMinor: price / 10n, stock: between(0, 100) },
            ],
          },
        },
      });
      void p;
    }
  }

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

main().finally(() => prisma.$disconnect().then(() => process.exit(0)));
