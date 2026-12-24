import { commonsCredit, type DraftItem } from "./drafts.js";

/**
 * Unlocked phones at US shop prices. They go in as hidden drafts with no stock, like the other lists. Where each price
 * came from, and when, is in docs/phone-price-sources.md. Prices move, so check them before taking an order.
 * Every phone has a photo of that exact model from Wikimedia Commons. Credits are only shown where the licence asks for them.
 */
const credit = commonsCredit;
const phone = (key: string, brand: string, model: string, title: string, description: string, priceMinor: bigint, storage: string, specs: Record<string, string> = {}): DraftItem =>
  ({ sku: `PHN-${key}`, slug: `${key}-phn`, title, description, categorySlug: "phones-tablets", priceMinor, photo: key, brand, model, specs: { Condition: "New", Storage: storage, Network: "Unlocked", ...specs } });

export const PHONES: readonly DraftItem[] = [
  // Apple
  phone("iphone-17-lavender", "Apple", "iPhone 17", "Apple iPhone 17 256GB – Lavender (Unlocked)", "6.3-inch ProMotion screen at up to 120Hz, the A19 chip and a 48MP dual camera.", 92_900n, "256GB", { Colour: "Lavender" }),
  phone("iphone-17-pro-silver", "Apple", "iPhone 17 Pro", "Apple iPhone 17 Pro 256GB – Silver (Unlocked)", "6.3-inch ProMotion screen, the A19 Pro chip and three 48MP cameras, in an aluminium body.", 109_900n, "256GB", { Colour: "Silver" }),
  phone("iphone-17-pro-cosmic-orange", "Apple", "iPhone 17 Pro", "Apple iPhone 17 Pro 256GB – Cosmic Orange (Unlocked)", "6.3-inch ProMotion screen, the A19 Pro chip and three 48MP cameras, in an aluminium body.", 109_900n, "256GB", { Colour: "Cosmic Orange", ...credit("茅野ふたば", "CC BY-SA 4.0") }),
  phone("iphone-air-cloud-white", "Apple", "iPhone Air", "Apple iPhone Air 256GB – Cloud White (Unlocked)", "Apple's thinnest iPhone: 5.6mm, with a 6.5-inch ProMotion screen, the A19 Pro chip and a 48MP camera. eSIM only.", 109_900n, "256GB", { Colour: "Cloud White" }),
  phone("iphone-16-ultramarine", "Apple", "iPhone 16", "Apple iPhone 16 128GB – Ultramarine (Unlocked)", "6.1-inch screen, the A18 chip, a 48MP dual camera and the Camera Control button.", 82_900n, "128GB", { Colour: "Ultramarine", ...credit("メイド理世", "CC BY-SA 4.0") }),
  // Samsung
  phone("galaxy-s26", "Samsung", "Galaxy S26", "Samsung Galaxy S26 256GB (Unlocked)", "Samsung's 2026 flagship with a 6.3-inch AMOLED screen at up to 120Hz and Galaxy AI.", 99_999n, "256GB", credit("Kyu3a", "CC BY-SA 4.0")),
  phone("galaxy-s26-plus", "Samsung", "Galaxy S26+", "Samsung Galaxy S26+ 256GB (Unlocked)", "6.7-inch QHD+ AMOLED screen at up to 120Hz, a bigger battery than the S26, and Galaxy AI.", 119_999n, "256GB", credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  phone("galaxy-s26-ultra", "Samsung", "Galaxy S26 Ultra", "Samsung Galaxy S26 Ultra 256GB (Unlocked)", "Samsung's top 2026 phone with a built-in S Pen, a 200MP main camera, the Privacy Display and Galaxy AI.", 139_999n, "256GB", credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  phone("iphone-18-pro-glacier", "Apple", "iPhone 18 Pro", "Apple iPhone 18 Pro 256GB – Glacier (Unlocked)", "Apple's 2026 Pro iPhone with the A20 Pro chip, a 48MP main camera with variable aperture and a smaller Dynamic Island.", 119_900n, "256GB", { Colour: "Glacier", ...credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself") }),
  phone("iphone-18-pro-max-burgundy", "Apple", "iPhone 18 Pro Max", "Apple iPhone 18 Pro Max 256GB – Burgundy (Unlocked)", "The larger iPhone 18 Pro, with the A20 Pro chip, a 48MP main camera with variable aperture and a bigger battery.", 129_900n, "256GB", { Colour: "Burgundy", ...credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself") }),
  phone("galaxy-z-flip8", "Samsung", "Galaxy Z Flip8", "Samsung Galaxy Z Flip8 256GB (Unlocked)", "Samsung's 2026 flip phone that folds in half, with a large cover screen and Galaxy AI.", 119_999n, "256GB", credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  phone("galaxy-z-fold8", "Samsung", "Galaxy Z Fold8", "Samsung Galaxy Z Fold8 256GB (Unlocked)", "Samsung's 2026 foldable that opens from a phone into a small tablet, with Galaxy AI.", 189_999n, "256GB", credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  phone("galaxy-z-fold8-ultra", "Samsung", "Galaxy Z Fold8 Ultra", "Samsung Galaxy Z Fold8 Ultra 256GB (Unlocked)", "Samsung's top 2026 foldable, opening from a phone into a small tablet, with Galaxy AI.", 209_999n, "256GB", credit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  phone("galaxy-s25-black", "Samsung", "Galaxy S25", "Samsung Galaxy S25 128GB (Unlocked)", "6.2-inch AMOLED screen at up to 120Hz, the Snapdragon 8 Elite for Galaxy chip and 12GB of memory.", 79_999n, "128GB", credit("Mandy Harper", "CC BY-SA 4.0", "background extended")),
  phone("galaxy-s25-ultra", "Samsung", "Galaxy S25 Ultra", "Samsung Galaxy S25 Ultra 256GB (Unlocked)", "6.9-inch AMOLED screen, a built-in S Pen and a 200MP main camera.", 129_999n, "256GB"),
  // Google
  phone("pixel-9a-peony", "Google", "Pixel 9a", "Google Pixel 9a 128GB – Peony (Unlocked)", "6.3-inch screen, the Tensor G4 chip, a 48MP camera and seven years of updates.", 49_900n, "128GB", { Colour: "Peony", ...credit("Maksdroider", "CC BY 4.0", "cropped, placed on a blurred copy of itself") }),
  phone("pixel-10-pro-moonstone", "Google", "Pixel 10 Pro", "Google Pixel 10 Pro 256GB – Moonstone (Unlocked)", "6.3-inch screen, the Tensor G5 chip and three cameras, including a 5x telephoto.", 109_900n, "256GB", { Colour: "Moonstone", ...credit("Fabe56", "CC BY-SA 4.0") }),
  // OnePlus
  phone("oneplus-13-black", "OnePlus", "OnePlus 13", "OnePlus 13 256GB – Black Eclipse (Unlocked)", "6.82-inch screen, the Snapdragon 8 Elite chip, Hasselblad-tuned cameras and a 6,000mAh battery.", 89_999n, "256GB", { Colour: "Black Eclipse", ...credit("Maksdroider", "CC BY-SA 4.0") }),
];
