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

/** A discovery card: a heading over real product pictures, linking to the filtered list of exactly those products. */
export interface Collection { key: string; title: string; categorySlugs: string[] }

export const COLLECTIONS: readonly Collection[] = [
  { key: "computers", title: "PCs & computing", categorySlugs: ["computers"] },
  { key: "fitness", title: "Fitness & sport", categorySlugs: ["sports"] },
  { key: "fashion", title: "Fashion finds", categorySlugs: ["fashion"] },
  { key: "home", title: "For your home", categorySlugs: ["appliances", "kitchen", "furniture-decor"] },
  { key: "accessories", title: "Bags & accessories", categorySlugs: ["bags", "watches-jewellery"] },
  { key: "beauty", title: "Beauty picks", categorySlugs: ["beauty"] },
  { key: "phones", title: "Phones & tablets", categorySlugs: ["phones-tablets"] },
  { key: "electronics", title: "Electronics & gaming", categorySlugs: ["electronics"] },
  { key: "shoes", title: "Shoes", categorySlugs: ["shoes"] },
  { key: "grocery", title: "Pantry & grocery", categorySlugs: ["groceries"] },
];
