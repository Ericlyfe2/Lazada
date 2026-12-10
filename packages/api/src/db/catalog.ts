import type { PrismaClient } from "@prisma/client";
import { demoPhotoUrls } from "./demoPhotos.js";

/** Deterministic RNG so the same seed gives the same catalogue. */
export function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// [name, min pesewas, max pesewas]
type Noun = readonly [string, number, number];
export const CATEGORIES: readonly { slug: string; name: string; nouns: readonly Noun[] }[] = [
  { slug: "phones-tablets", name: "Phones & Tablets", nouns: [["Smartphone 128GB", 120_000, 1_800_000], ['Android Tablet 10"', 90_000, 450_000], ["Power Bank 20000mAh", 9_000, 25_000], ["Wireless Earbuds", 6_000, 40_000], ["Phone Case", 800, 4_500], ["Fast Charger 65W", 3_500, 12_000], ["Smart Watch", 12_000, 70_000], ["Bluetooth Speaker", 7_000, 45_000], ["Screen Protector", 500, 2_500], ["USB-C Cable 2m", 700, 3_500]] },
  { slug: "beauty", name: "Beauty", nouns: [["Shea Butter 500g", 2_500, 9_000], ["Black Soap Bar", 800, 3_000], ["Hair Growth Oil", 3_500, 12_000], ["Face Serum 30ml", 6_000, 25_000], ["Lip Gloss Set", 2_000, 8_000], ["Eau de Parfum 50ml", 12_000, 45_000], ["Body Lotion 400ml", 2_500, 9_000], ["Hair Dryer", 9_000, 30_000], ["Makeup Brush Set", 2_500, 12_000], ["Sunscreen SPF50", 3_500, 11_000]] },
  { slug: "appliances", name: "Home Appliances", nouns: [['Standing Fan 16"', 25_000, 55_000], ["Electric Kettle 1.8L", 8_000, 22_000], ["Blender 1.5L", 15_000, 45_000], ["Rice Cooker 5L", 20_000, 60_000], ["Washing Machine Twin Tub", 180_000, 450_000], ["Gas Cooker 4 Burner", 90_000, 250_000], ["Microwave Oven 20L", 55_000, 140_000], ["Steam Iron", 6_000, 20_000], ["Deep Freezer 200L", 250_000, 600_000], ["Air Fryer 4L", 30_000, 90_000]] },
  { slug: "fashion", name: "Fashion", nouns: [["Kente Print Shirt", 8_000, 30_000], ["Ankara Dress", 9_000, 40_000], ["Cargo Trousers", 7_000, 22_000], ["Running Sneakers", 15_000, 60_000], ["Leather Sandals", 6_000, 25_000], ["Cotton T-Shirt Pack", 4_500, 15_000], ["Denim Jacket", 12_000, 40_000], ["Church Hat", 4_000, 18_000], ["Slim Fit Jeans", 9_000, 28_000], ["Hoodie", 8_000, 26_000]] },
  { slug: "groceries", name: "Groceries", nouns: [["Palm Oil 1L", 2_500, 6_000], ["Jollof Rice Spice Mix", 800, 2_500], ["Gari 5kg", 3_500, 9_000], ["Tom Brown Cereal 1kg", 2_500, 7_000], ["Cocoa Powder 500g", 3_000, 9_000], ["Sunflower Oil 3L", 9_000, 22_000], ["Basmati Rice 5kg", 8_000, 20_000], ["Tinned Tomato Paste 6pk", 3_000, 8_000], ["Ghana Honey 500ml", 3_500, 10_000], ["Plantain Chips 12pk", 3_000, 9_000]] },
  { slug: "bags", name: "Bags & Accessories", nouns: [["Leather Tote Bag", 12_000, 60_000], ["Crossbody Bag", 8_000, 35_000], ["Laptop Backpack", 9_000, 40_000], ["Beaded Necklace", 2_000, 9_000], ["Wrist Watch", 8_000, 80_000], ["Sunglasses", 3_000, 15_000], ["Leather Belt", 3_500, 14_000], ["Travel Duffel Bag", 9_000, 35_000], ["Wallet", 2_500, 12_000], ["Cap", 1_800, 7_000]] },
  { slug: "kitchen", name: "Kitchen & Dining", nouns: [["Non-stick Pan 28cm", 6_000, 18_000], ["Cooking Pot Set", 15_000, 60_000], ["Food Flask 1L", 4_000, 12_000], ["Cutlery Set 24pc", 5_000, 20_000], ["Mortar and Pestle", 3_500, 12_000], ["Dinner Plate Set", 8_000, 30_000], ["Knife Set 6pc", 4_500, 18_000], ["Food Storage Containers 10pc", 3_500, 12_000], ["Water Dispenser", 30_000, 90_000], ["Chopping Board", 1_800, 7_000]] },
  { slug: "sports", name: "Sports & Stationery", nouns: [["Sketchbook B5", 1_200, 4_500], ["Football Size 5", 7_000, 25_000], ["Yoga Mat", 6_000, 18_000], ["Skipping Rope", 1_500, 5_000], ["Gel Pen Pack 12", 1_200, 3_500], ["Dumbbell Set 10kg", 15_000, 45_000], ["School Backpack", 7_000, 25_000], ["Resistance Bands Set", 3_000, 10_000], ["Notebook Pack 5", 2_000, 7_000], ["Badminton Racket Pair", 5_000, 18_000]] },
];
export const ADJ = ["Premium", "Original", "Classic", "Pro", "Everyday", "Deluxe", "Slim", "Heavy Duty", "Travel", "Smart", "Ultra", "Eco", "Compact", "Elite", "Essential", "Royal"] as const;

export const SELLERS = [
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

export const slugify = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

interface GenerateOptions {
  /** How many products to create in each category. */
  perCategory: number;
  /** Seeded generator. */
  rand: () => number;
  /** Goes into slugs and SKUs so every run stays unique, e.g. "s" for the base seed or "d20261207" for a daily drop. */
  tag: string;
}

/** Create products across every existing category. Returns the number created. */
export async function generateProducts(prisma: PrismaClient, opts: GenerateOptions): Promise<number> {
  const { rand, tag, perCategory } = opts;
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

  const sellers = await prisma.seller.findMany();
  const categories = await prisma.category.findMany();
  if (sellers.length === 0 || categories.length === 0) return 0;
  const mall = sellers.filter((s) => s.isMall);
  const pool = mall.length > 0 ? mall : sellers;

  let n = 0;
  for (const cat of CATEGORIES) {
    const category = categories.find((c) => c.slug === cat.slug);
    if (!category) continue;
    for (let k = 0; k < perCategory; k++) {
      n++;
      const noun = cat.nouns[k % cat.nouns.length] as Noun;
      const title = `${pick(ADJ)} ${noun[0]} #${n}`;
      const slug = `${slugify(title)}-${tag}-${n}`;
      const price = BigInt(Math.round(between(noun[1], noun[2]) / 50) * 50); // GH₵0.50 steps look real
      const seller = rand() < 0.35 ? pick(pool) : pick(sellers);
      await prisma.product.create({
        data: {
          sellerId: seller.id,
          categoryId: category.id,
          title,
          slug,
          description: `${title} from ${seller.name}. Genuine quality, shipped from ${seller.city}.`,
          priceMinor: price,
          compareAtMinor: rand() < 0.4 ? (price * BigInt(100 + between(8, 45))) / 100n : null,
          rating: (3.8 + rand() * 1.2).toFixed(1),
          soldCount: Math.floor(Math.pow(rand(), 2.2) * 12000),
          freeShipping: rand() < 0.6,
          coinEligible: rand() < 0.45,
          images: { create: demoPhotoUrls(slugify(noun[0]), n).map((url, sort) => ({ url, sort })) },
          variants: {
            create: [
              { name: "Default", sku: `SKU-${tag}-${n}-A`, priceDeltaMinor: 0n, stock: between(5, 200) },
              { name: "Premium", sku: `SKU-${tag}-${n}-B`, priceDeltaMinor: price / 10n, stock: between(0, 100) },
            ],
          },
        },
      });
    }
  }
  return n;
}
