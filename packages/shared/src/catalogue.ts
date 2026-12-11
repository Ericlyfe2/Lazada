/**
 * Planning targets for the sourced catalogue (they add up to 2,000) and the storefront collections. A target is a goal,
 * never a count: progress is always measured from real, published, supplier-backed products.
 */
export interface CatalogueGroup { key: string; label: string; target: number; categorySlugs: string[] }

export const CATALOGUE_GROUPS: readonly CatalogueGroup[] = [
  { key: "electronics", label: "Electronics", target: 250, categorySlugs: ["electronics"] },
  { key: "phones", label: "Phones & accessories", target: 200, categorySlugs: ["phones-tablets"] },
  { key: "computers", label: "Computers", target: 150, categorySlugs: ["computers"] },
  { key: "fashion", label: "Fashion", target: 250, categorySlugs: ["fashion", "bags"] },
  { key: "shoes", label: "Shoes", target: 150, categorySlugs: ["shoes"] },
  { key: "beauty", label: "Beauty", target: 150, categorySlugs: ["beauty"] },
  { key: "home", label: "Home & kitchen", target: 200, categorySlugs: ["appliances", "kitchen"] },
  { key: "furniture", label: "Furniture & decor", target: 100, categorySlugs: ["furniture-decor"] },
  { key: "sports", label: "Sports", target: 100, categorySlugs: ["sports"] },
  { key: "baby", label: "Baby & children", target: 100, categorySlugs: ["baby-children"] },
  { key: "watches", label: "Watches & jewellery", target: 100, categorySlugs: ["watches-jewellery"] },
  { key: "grocery", label: "Grocery", target: 100, categorySlugs: ["groceries"] },
  { key: "automotive", label: "Automotive", target: 50, categorySlugs: ["automotive"] },
  { key: "other", label: "Other", target: 100, categorySlugs: ["other"] },
];

export const CATALOGUE_TARGET = CATALOGUE_GROUPS.reduce((n, g) => n + g.target, 0);

/** One picture on a discovery card: a whole category, or the products in the card's categories matching `q`. */
export interface CollectionTile { label: string; category?: string; q?: string }

/**
 * A discovery card: a heading over up to four labelled pictures of real products. A tile with nothing on sale is
 * skipped, so list more tiles than the four that are shown.
 */
export interface Collection { key: string; title: string; categorySlugs: string[]; tiles: CollectionTile[] }

export const COLLECTIONS: readonly Collection[] = [
  { key: "home", title: "Refresh your home", categorySlugs: ["appliances", "kitchen", "furniture-decor"], tiles: [
    { label: "Kitchen & dining", category: "kitchen" }, { label: "Home appliances", category: "appliances" }, { label: "Furniture & d\u00e9cor", category: "furniture-decor" },
    { label: "Fans", q: "fan" }, { label: "Blenders", q: "blender" }, { label: "Kettles", q: "kettle" }] },
  { key: "accessories", title: "Finish your outfit", categorySlugs: ["bags", "watches-jewellery"], tiles: [
    { label: "Bags", q: "bag" }, { label: "Watches", q: "watch" }, { label: "Jewellery", q: "necklace" }, { label: "Sunglasses", q: "sunglasses" },
    { label: "Backpacks", q: "backpack" }, { label: "Wallets", q: "wallet" }] },
  { key: "fashion", title: "Step into style", categorySlugs: ["fashion", "shoes"], tiles: [
    { label: "Dresses", q: "dress" }, { label: "Shirts", q: "shirt" }, { label: "Sneakers", q: "sneakers" }, { label: "Sandals", q: "sandals" },
    { label: "Jeans", q: "jeans" }, { label: "Hoodies", q: "hoodie" }] },
  { key: "beauty", title: "Your beauty routine", categorySlugs: ["beauty"], tiles: [
    { label: "Face serums", q: "serum" }, { label: "Lip gloss", q: "lip gloss" }, { label: "Brushes", q: "brush" }, { label: "Fragrance", q: "parfum" },
    { label: "Hair care", q: "hair" }, { label: "Body care", q: "lotion" }] },
  { key: "phones", title: "Phones and extras", categorySlugs: ["phones-tablets"], tiles: [
    { label: "Smartphones", q: "smartphone" }, { label: "Earbuds", q: "earbuds" }, { label: "Power banks", q: "power bank" }, { label: "Smart watches", q: "smart watch" },
    { label: "Chargers", q: "charger" }, { label: "Cases", q: "case" }] },
  { key: "fitness", title: "Get moving", categorySlugs: ["sports"], tiles: [
    { label: "Weights", q: "dumbbell" }, { label: "Yoga", q: "yoga" }, { label: "Football", q: "football" }, { label: "Resistance bands", q: "resistance" },
    { label: "Skipping ropes", q: "skipping" }, { label: "Racket sports", q: "racket" }] },
  { key: "grocery", title: "Stock your pantry", categorySlugs: ["groceries"], tiles: [
    { label: "Rice", q: "rice" }, { label: "Cooking oil", q: "oil" }, { label: "Snacks", q: "chips" }, { label: "Breakfast", q: "cereal" },
    { label: "Spices & paste", q: "spice" }, { label: "Honey", q: "honey" }] },
  { key: "computers", title: "Set up your desk", categorySlugs: ["computers"], tiles: [
    { label: "Laptops", q: "laptop" }, { label: "Monitors", q: "monitor" }, { label: "Keyboards", q: "keyboard" }, { label: "Mice", q: "mouse" },
    { label: "Printers", q: "printer" }, { label: "Storage", q: "ssd" }] },
  { key: "electronics", title: "Screens and sound", categorySlugs: ["electronics"], tiles: [
    { label: "TVs", q: "tv" }, { label: "Speakers", q: "speaker" }, { label: "Headphones", q: "headphone" }, { label: "Gaming", q: "gaming" },
    { label: "Cameras", q: "camera" }, { label: "Projectors", q: "projector" }] },
];
