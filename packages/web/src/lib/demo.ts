import type { CategoryNode, HomePayload, Page, ProductCard } from "@lazaada/shared";

/**
 * Offline showcase catalogue. Shown only when the API can't be reached (for example a
 * fresh deploy whose database isn't seeded yet) so the storefront never looks empty.
 */
const NOUNS: readonly (readonly [string, number, number])[] = [
  ["Smartphone 128GB", 1200, 8000], ["Wireless Earbuds", 60, 400], ["Power Bank 20000mAh", 90, 250], ["Smart Watch", 120, 700],
  ["Shea Butter 500g", 25, 90], ["Face Serum 30ml", 60, 250], ["Eau de Parfum 50ml", 120, 450], ["Hair Dryer", 90, 300],
  ["Electric Kettle 1.8L", 80, 220], ["Blender 1.5L", 150, 450], ["Air Fryer 4L", 300, 900], ["Standing Fan 16\"", 250, 550],
  ["Kente Print Shirt", 80, 300], ["Ankara Dress", 90, 400], ["Running Sneakers", 150, 600], ["Denim Jacket", 120, 400],
  ["Palm Oil 1L", 25, 60], ["Basmati Rice 5kg", 80, 200], ["Ghana Honey 500ml", 35, 100], ["Plantain Chips 12pk", 30, 90],
  ["Leather Tote Bag", 120, 600], ["Laptop Backpack", 90, 400], ["Wrist Watch", 80, 800], ["Sunglasses", 30, 150],
  ["Non-stick Pan 28cm", 60, 180], ["Cooking Pot Set", 150, 600], ["Food Flask 1L", 40, 120], ["Knife Set 6pc", 45, 180],
  ["Football Size 5", 70, 250], ["Yoga Mat", 60, 180], ["Dumbbell Set 10kg", 150, 450], ["School Backpack", 70, 250],
];
const ADJ = ["Premium", "Original", "Classic", "Pro", "Everyday", "Deluxe", "Smart", "Ultra", "Eco", "Compact", "Elite", "Royal"];
const SELLERS = [
  { name: "Accra Mega Mall", city: "Accra", isMall: true }, { name: "Kumasi Tech Hub", city: "Kumasi", isMall: true },
  { name: "Glow Ghana Official", city: "Accra", isMall: true }, { name: "HomeStar Appliances", city: "Tema", isMall: true },
  { name: "Adinkra Fashion House", city: "Kumasi", isMall: false }, { name: "Takoradi Traders", city: "Takoradi", isMall: false },
  { name: "Osu Beauty Bar", city: "Accra", isMall: false }, { name: "Sporty GH", city: "Accra", isMall: false },
];
export const DEMO_CATEGORIES: CategoryNode[] = [
  ["phones-tablets", "Phones & Tablets"], ["beauty", "Beauty"], ["appliances", "Home Appliances"], ["fashion", "Fashion"],
  ["groceries", "Groceries"], ["bags", "Bags & Accessories"], ["kitchen", "Kitchen & Dining"], ["sports", "Sports & Stationery"],
].map(([slug, name]) => ({ id: `demo-cat-${slug}`, slug: slug as string, name: name as string, iconUrl: null, children: [] }));

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const fmt = new Intl.NumberFormat("en-GH", { style: "currency", currency: "GHS" });
const money = (minor: number) => ({
  baseMinor: minor, baseCurrency: "GHS" as const, displayMinor: minor, displayCurrency: "GHS" as const,
  formatted: fmt.format(minor / 100), rate: "1", rateAsOf: new Date().toISOString(),
});

export function demoProduct(n: number): ProductCard {
  const r = rng(n * 7919 + 13);
  const noun = NOUNS[n % NOUNS.length]!;
  const seller = SELLERS[Math.floor(r() * SELLERS.length)]!;
  const title = `${ADJ[Math.floor(r() * ADJ.length)]} ${noun[0]}`;
  const price = Math.round((noun[1] + r() * (noun[2] - noun[1])) * 2) * 50;
  const off = r() < 0.5 ? 8 + Math.floor(r() * 38) : null;
  const slug = `demo-${n}`;
  return {
    id: slug, slug, title,
    imageUrl: `https://picsum.photos/seed/lazaada-demo-${n}/600/${r() < 0.5 ? 600 : 750}`,
    price: money(price),
    compareAt: off ? money(Math.round((price * (100 + off)) / 100)) : null,
    discountPct: off,
    freeShipping: r() < 0.6, coinEligible: r() < 0.45, coinSavings: null,
    seller: { id: `demo-s-${seller.name}`, slug: seller.name.toLowerCase().replace(/\W+/g, "-"), ...seller },
    rating: Math.round((3.9 + r() * 1.1) * 10) / 10,
    soldCount: Math.floor(Math.pow(r(), 2.2) * 12000),
  };
}

export function demoPage(offset: number, size = 24): Page<ProductCard> {
  const items = Array.from({ length: size }, (_, i) => demoProduct(offset + i));
  return { items, nextCursor: offset + size < 480 ? String(offset + size) : null, rateStale: false };
}

export function demoHome(): HomePayload {
  return {
    serverNow: new Date().toISOString(),
    trending: ["smartphone", "sneakers", "air fryer", "kente", "shea butter", "power bank", "backpack"],
    categories: DEMO_CATEGORIES,
    promos: { products: Array.from({ length: 6 }, (_, i) => demoProduct(100 + i)), voucher: money(10000) },
    flashSale: { endsAt: new Date(Date.now() + 3 * 3600_000).toISOString(), items: Array.from({ length: 10 }, (_, i) => demoProduct(200 + i)) },
    feed: demoPage(0),
    rateStale: false,
  };
}
