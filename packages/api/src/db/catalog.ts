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

/** What a shopper reads for an item whose photo is filed under its original name (the photo file names cannot change). US units, US words. */
export const DISPLAY_NAME: Readonly<Record<string, string>> = {
  "Kente Print Shirt": "Patterned Shirt",
  "Ankara Dress": "Printed Dress",
  "Jollof Rice Spice Mix": "All-Purpose Spice Mix",
  "Ghana Honey 500ml": "Wildflower Honey 16oz",
  "Palm Oil 1L": "Coconut Oil 32oz",
  "Gari 5kg": "Tapioca Flour 10lb",
  "Tom Brown Cereal 1kg": "Oat Cereal 32oz",
  "Church Hat": "Sun Hat",
  "Football Size 5": "Soccer Ball Size 5",
  "Gas Cooker 4 Burner": "Gas Range 4 Burner",
  "Tinned Tomato Paste 6pk": "Canned Tomato Paste 6pk",
  "Deep Freezer 200L": "Chest Freezer 7 cu ft",
  "Skipping Rope": "Jump Rope",
  "Dumbbell Set 10kg": "Dumbbell Set 20lb",
  "Non-stick Pan 28cm": "Non-stick Pan 11in",
  "Basmati Rice 5kg": "Basmati Rice 10lb",
  "Cocoa Powder 500g": "Cocoa Powder 16oz",
  "Cargo Trousers": "Cargo Pants",
  "Sunflower Oil 3L": "Sunflower Oil 1 gal",
  "Electric Kettle 1.8L": "Electric Kettle 1.7qt",
  "Rice Cooker 5L": "Rice Cooker 10-Cup",
  "Food Flask 1L": "Insulated Flask 32oz",
  "Shea Butter 500g": "Shea Butter 16oz",
  "Body Lotion 400ml": "Body Lotion 13.5oz",
  "Face Serum 30ml": "Face Serum 1oz",
  "Eau de Parfum 50ml": "Eau de Parfum 1.7oz",
  "Microwave Oven 20L": "Microwave Oven 0.7 cu ft",
  "Blender 1.5L": "Blender 50oz",
  "Air Fryer 4L": "Air Fryer 4qt",
  "Sketchbook B5": "Sketchbook 7x10in",
};
export const displayName = (noun: string): string => DISPLAY_NAME[noun] ?? noun;

// [name, min US cents, max US cents]
type Noun = readonly [string, number, number];
export const CATEGORIES: readonly { slug: string; name: string; nouns: readonly Noun[] }[] = [
  { slug: "phones-tablets", name: "Phones & Tablets", nouns: [["Smartphone 128GB", 9_816, 147_240], ['Android Tablet 10"', 7_362, 36_810], ["Power Bank 20000mAh", 736, 2_045], ["Wireless Earbuds", 491, 3_272], ["Phone Case", 65, 368], ["Fast Charger 65W", 286, 982], ["Smart Watch", 982, 5_726], ["Bluetooth Speaker", 573, 3_681], ["Screen Protector", 50, 204], ["USB-C Cable 2m", 57, 286]] },
  { slug: "beauty", name: "Beauty", nouns: [["Shea Butter 500g", 204, 736], ["Black Soap Bar", 65, 245], ["Hair Growth Oil", 286, 982], ["Face Serum 30ml", 491, 2_045], ["Lip Gloss Set", 164, 654], ["Eau de Parfum 50ml", 982, 3_681], ["Body Lotion 400ml", 204, 736], ["Hair Dryer", 736, 2_454], ["Makeup Brush Set", 204, 982], ["Sunscreen SPF50", 286, 900]] },
  { slug: "appliances", name: "Home Appliances", nouns: [['Standing Fan 16"', 2_045, 4_499], ["Electric Kettle 1.8L", 654, 1_800], ["Blender 1.5L", 1_227, 3_681], ["Rice Cooker 5L", 1_636, 4_908], ["Washing Machine Twin Tub", 14_724, 36_810], ["Gas Cooker 4 Burner", 7_362, 20_450], ["Microwave Oven 20L", 4_499, 11_452], ["Steam Iron", 491, 1_636], ["Deep Freezer 200L", 20_450, 49_080], ["Air Fryer 4L", 2_454, 7_362]] },
  { slug: "fashion", name: "Fashion", nouns: [["Kente Print Shirt", 654, 2_454], ["Ankara Dress", 736, 3_272], ["Cargo Trousers", 573, 1_800], ["Running Sneakers", 1_227, 4_908], ["Leather Sandals", 491, 2_045], ["Cotton T-Shirt Pack", 368, 1_227], ["Denim Jacket", 982, 3_272], ["Church Hat", 327, 1_472], ["Slim Fit Jeans", 736, 2_290], ["Hoodie", 654, 2_127]] },
  { slug: "groceries", name: "Groceries", nouns: [["Palm Oil 1L", 204, 491], ["Jollof Rice Spice Mix", 65, 204], ["Gari 5kg", 286, 736], ["Tom Brown Cereal 1kg", 204, 573], ["Cocoa Powder 500g", 245, 736], ["Sunflower Oil 3L", 736, 1_800], ["Basmati Rice 5kg", 654, 1_636], ["Tinned Tomato Paste 6pk", 245, 654], ["Ghana Honey 500ml", 286, 818], ["Plantain Chips 12pk", 245, 736]] },
  { slug: "bags", name: "Bags & Accessories", nouns: [["Leather Tote Bag", 982, 4_908], ["Crossbody Bag", 654, 2_863], ["Laptop Backpack", 736, 3_272], ["Beaded Necklace", 164, 736], ["Wrist Watch", 654, 6_544], ["Sunglasses", 245, 1_227], ["Leather Belt", 286, 1_145], ["Travel Duffel Bag", 736, 2_863], ["Wallet", 204, 982], ["Cap", 147, 573]] },
  { slug: "kitchen", name: "Kitchen & Dining", nouns: [["Non-stick Pan 28cm", 491, 1_472], ["Cooking Pot Set", 1_227, 4_908], ["Food Flask 1L", 327, 982], ["Cutlery Set 24pc", 409, 1_636], ["Mortar and Pestle", 286, 982], ["Dinner Plate Set", 654, 2_454], ["Knife Set 6pc", 368, 1_472], ["Food Storage Containers 10pc", 286, 982], ["Water Dispenser", 2_454, 7_362], ["Chopping Board", 147, 573]] },
  { slug: "sports", name: "Sports & Stationery", nouns: [["Sketchbook B5", 98, 368], ["Football Size 5", 573, 2_045], ["Yoga Mat", 491, 1_472], ["Skipping Rope", 123, 409], ["Gel Pen Pack 12", 98, 286], ["Dumbbell Set 10kg", 1_227, 3_681], ["School Backpack", 573, 2_045], ["Resistance Bands Set", 245, 818], ["Notebook Pack 5", 164, 573], ["Badminton Racket Pair", 409, 1_472]] },
];
export const ADJ = ["Premium", "Original", "Classic", "Pro", "Everyday", "Deluxe", "Slim", "Heavy Duty", "Travel", "Smart", "Ultra", "Eco", "Compact", "Elite", "Essential", "Royal"] as const;

export const SELLERS = [
  { name: "Liberty Mega Mall", city: "Austin, TX", isMall: true },
  { name: "Brooklyn Tech Hub", city: "Brooklyn, NY", isMall: true },
  { name: "Glow Beauty Official", city: "Los Angeles, CA", isMall: true },
  { name: "HomeStar Appliances", city: "Dallas, TX", isMall: true },
  { name: "Heritage Fashion House", city: "Atlanta, GA", isMall: false },
  { name: "Pacific Coast Crafts", city: "San Diego, CA", isMall: false },
  { name: "Lakeshore Traders", city: "Chicago, IL", isMall: false },
  { name: "Heartland Fresh Foods", city: "Kansas City, MO", isMall: false },
  { name: "Sunset Beauty Bar", city: "Miami, FL", isMall: false },
  { name: "Silicon Gadget Store", city: "San Jose, CA", isMall: false },
  { name: "Midtown Bags", city: "Charlotte, NC", isMall: false },
  { name: "Sporty USA", city: "Denver, CO", isMall: false },
] as const;

/** Shop-style US prices: $9.99, $24.99. Under $5 they round to the nearest 5 cents instead. */
export const charm = (cents: number): bigint => (cents >= 500 ? BigInt(Math.floor(cents / 100) * 100 + 99) : BigInt(Math.max(199, Math.round((cents + 1) / 50) * 50 - 1)));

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
      const title = `${pick(ADJ)} ${displayName(noun[0])} #${n}`;
      const slug = `${slugify(title)}-${tag}-${n}`;
      const price = charm(between(noun[1], noun[2]));
      const seller = rand() < 0.35 ? pick(pool) : pick(sellers);
      await prisma.product.create({
        data: {
          sellerId: seller.id,
          categoryId: category.id,
          title,
          slug,
          description: `${title} from ${seller.name}. Genuine quality, ships from ${seller.city}.`,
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
