import type { DraftItem } from "./drafts.js";

/**
 * Consoles (under Gaming) and gaming laptops (under Computers). Every price is one a US shop was asking for that exact configuration; where each came
 * from, and when, is in docs/electronics-price-sources.md. Prices move: check them again before making an item active.
 * Photos under a Creative Commons licence need their credit shown, so it is part of the specifications.
 */
const SLIM_PHOTO = { "Photo credit": "Kskhh, CC BY-SA 4.0, via Wikimedia Commons (resized)" };
const ps = (key: string, title: string, description: string, priceMinor: bigint, photo: string | null, model: string, specs: Record<string, string>): DraftItem =>
  ({ sku: `ELC-${key}`, slug: `${key}-elc`, title, description, categorySlug: "gaming", priceMinor, photo, brand: "Sony", model, specs });
const laptop = (key: string, brand: string, model: string, title: string, priceMinor: bigint, photo: string | null, specs: Record<string, string>): DraftItem =>
  ({ sku: `ELC-${key}`, slug: `${key}-elc`, title, description: `${title}. ${specs["Processor"]}, ${specs["Graphics"]}, ${specs["Memory"]} memory and ${specs["Storage"]} storage.`, categorySlug: "computers", priceMinor, photo, brand, model, specs });

export const ELECTRONICS: readonly DraftItem[] = [
  ps("ps5-slim-1tb", "Sony PlayStation 5 Console (Slim, Disc) 1TB", "PlayStation 5 console with a disc drive and 1TB of storage. New.", 64_900n, "ps5-slim", "PlayStation 5", { Storage: "1TB", "Disc drive": "Yes", Condition: "New" }),
  ps("ps5-digital-825gb", "Sony PlayStation 5 Digital Edition 825GB", "PlayStation 5 Digital Edition with 825GB of storage. It has no disc drive: games are downloaded. New.", 59_900n, "ps5-digital-illustration", "PlayStation 5 Digital Edition", { Storage: "825GB", "Disc drive": "No", Condition: "New" }),
  ps("ps5-pro-2tb", "Sony PlayStation 5 Pro 2TB", "PlayStation 5 Pro console with 2TB of storage. It has no disc drive: games are downloaded. New.", 89_900n, "ps5-pro", "PlayStation 5 Pro", { Storage: "2TB", "Disc drive": "No", Condition: "New", "Photo credit": "BeatEmUps, CC BY 3.0, via Wikimedia Commons (resized)" }),
  ps("ps4-500gb-refurbished", "Sony PlayStation 4 500GB, Black (Refurbished)", "Original PlayStation 4 console with 500GB of storage. Refurbished, not new.", 37_600n, "ps4", "PlayStation 4", { Storage: "500GB", Color: "Black", Condition: "Refurbished" }),
  ps("ps4-slim-500gb-refurbished", "Sony PlayStation 4 Slim 500GB, Black (Refurbished)", "PlayStation 4 Slim console with 500GB of storage. Refurbished, not new.", 26_200n, "ps4-slim", "PlayStation 4 Slim", { Storage: "500GB", Color: "Black", Condition: "Refurbished", ...SLIM_PHOTO }),
  ps("ps4-slim-1tb-refurbished", "Sony PlayStation 4 Slim 1TB, Black (Refurbished)", "PlayStation 4 Slim console with 1TB of storage. Refurbished, not new.", 28_300n, "ps4-slim", "PlayStation 4 Slim", { Storage: "1TB", Color: "Black", Condition: "Refurbished", ...SLIM_PHOTO }),
  ps("ps4-pro-1tb-refurbished", "Sony PlayStation 4 Pro 1TB, Black (Refurbished)", "PlayStation 4 Pro console with 1TB of storage. Refurbished, not new.", 38_700n, "ps4-pro", "PlayStation 4 Pro", { Storage: "1TB", Color: "Black", Condition: "Refurbished" }),
  laptop("rog-strix-g16-5070ti", "ASUS", "ROG Strix G16", "ASUS ROG Strix G16 16\" Gaming Laptop, RTX 5070 Ti", 229_999n, "rog-strix-g16", { Processor: "AMD Ryzen 9 8940HX", Graphics: "NVIDIA GeForce RTX 5070 Ti", Memory: "16GB DDR5", Storage: "1TB SSD", Screen: "16-inch, 165Hz", Condition: "New", "Photo credit": "P1898, CC BY 4.0, via Wikimedia Commons (cropped)" }),
  laptop("hp-hyperx-omen-15-5070", "HP", "15-gb0090wm", "HP HyperX OMEN 15 15.3\" Gaming Laptop, RTX 5070", 149_999n, "hp-omen-15-illustration", { Processor: "AMD Ryzen 9 8940HX", Graphics: "NVIDIA GeForce RTX 5070 (8GB)", Memory: "16GB DDR5", Storage: "1TB SSD", Screen: "15.3-inch, 2560 x 1600, 180Hz", Condition: "New" }),
  laptop("msi-katana-15-hx-5070", "MSI", "B14WGK-016US", "MSI Katana 15 HX 15.6\" Gaming Laptop, RTX 5070", 216_340n, "msi-katana-15-illustration", { Processor: "Intel Core i9-14900HX", Graphics: "NVIDIA GeForce RTX 5070 (8GB)", Memory: "32GB DDR5", Storage: "1TB SSD", Screen: "15.6-inch, 2560 x 1440, 165Hz", Condition: "New" }),
  laptop("alienware-16-aurora-4050", "Dell", "AC16250", "Alienware 16 Aurora 16\" Gaming Laptop, RTX 4050", 119_999n, "alienware-16-aurora-illustration", { Processor: "Intel Core 7 240H", Graphics: "NVIDIA GeForce RTX 4050 (6GB)", Memory: "16GB DDR5", Storage: "1TB SSD", Screen: "16-inch, 2560 x 1600, 120Hz", Condition: "New" }),
  laptop("razer-blade-16-5080", "Razer", "RZ09-05818EN3-R3U1", "Razer Blade 16 (2026) 16\" OLED Gaming Laptop, RTX 5080", 399_999n, "razer-blade-16-5080-illustration", { Processor: "Intel Core Ultra 9 386H", Graphics: "NVIDIA GeForce RTX 5080 (16GB)", Memory: "32GB LPDDR5X", Storage: "1TB SSD", Screen: "16-inch OLED, 2560 x 1600, 240Hz", Condition: "New" }),
  laptop("razer-blade-16-5070ti", "Razer", "RZ09-05817EN3-R3U1", "Razer Blade 16 (2026) 16\" OLED Gaming Laptop, RTX 5070 Ti", 349_999n, "razer-blade-16-5070ti-illustration", { Processor: "Intel Core Ultra 9 386H", Graphics: "NVIDIA GeForce RTX 5070 Ti (12GB)", Memory: "32GB LPDDR5X", Storage: "1TB SSD", Screen: "16-inch OLED, 2560 x 1600, 240Hz", Condition: "New" }),
];
