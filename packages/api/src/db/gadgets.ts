import { commonsCredit, type DraftItem } from "./drafts.js";

/**
 * Tablets, earbuds, headphones, a watch, a headset and cameras at US shop prices, as hidden drafts with no stock. Where each price
 * came from, and when, is in docs/gadget-price-sources.md. Apple prices are the ones after its June 2026 rise.
 * Every item has a photo of that exact model from Wikimedia Commons; most are CC0, which asks for no credit.
 */
const gadget = (key: string, categorySlug: string, brand: string, model: string, title: string, description: string, priceMinor: bigint, specs: Record<string, string> = {}): DraftItem =>
  ({ sku: `GDG-${key}`, slug: `${key}-gdg`, title, description, categorySlug, priceMinor, photo: key, brand, model, specs: { Condition: "New", ...specs } });

const NO_PENCIL = "Wi-Fi model. Apple Pencil not included.";

export const GADGETS: readonly DraftItem[] = [
  // Earbuds and tablets
  gadget("airpods-4-anc", "phones-tablets", "Apple", "AirPods 4", "Apple AirPods 4 with Active Noise Cancellation", "Open-fit AirPods with Active Noise Cancellation, Transparency mode and a USB-C charging case.", 17_900n),
  gadget("airpods-pro-3", "phones-tablets", "Apple", "AirPods Pro 3", "Apple AirPods Pro 3", "In-ear AirPods with Active Noise Cancellation, heart-rate sensing and a USB-C charging case.", 24_900n, commonsCredit("Auggie G", "CC BY 3.0", "background extended")),
  gadget("ipad-pro-11-m5-silver", "phones-tablets", "Apple", "iPad Pro 11-inch (M5)", "Apple iPad Pro 11-inch (M5) 256GB Wi-Fi – Silver", `11-inch Ultra Retina XDR (OLED) screen and the M5 chip. ${NO_PENCIL}`, 119_900n, { Storage: "256GB", Colour: "Silver" }),
  gadget("ipad-pro-13-m5-space-black", "phones-tablets", "Apple", "iPad Pro 13-inch (M5)", "Apple iPad Pro 13-inch (M5) 256GB Wi-Fi – Space Black", `13-inch Ultra Retina XDR (OLED) screen and the M5 chip. ${NO_PENCIL}`, 149_900n, { Storage: "256GB", Colour: "Space Black" }),
  // Headphones
  gadget("airpods-max-2-midnight", "electronics", "Apple", "AirPods Max 2", "Apple AirPods Max 2 – Midnight", "Over-ear headphones with the H2 chip, Active Noise Cancellation and a USB-C port.", 54_900n, { Colour: "Midnight", ...commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself") }),
  gadget("shokz-openrun-grey", "electronics", "Shokz", "OpenRun", "Shokz OpenRun Bone Conduction Headphones – Grey", "Open-ear bone conduction sport headphones that leave your ears free. IP67 and up to 8 hours per charge.", 12_995n, { Colour: "Grey", ...commonsCredit("Lëa-Kim Châteauneuf", "CC BY-SA 2.0", "background extended") }),
  gadget("soundcore-space-q45-black", "electronics", "Soundcore by Anker", "Space Q45", "Soundcore Space Q45 Noise Cancelling Headphones – Black", "Over-ear headphones with adaptive noise cancelling, LDAC and up to 50 hours of playtime.", 13_999n, { Colour: "Black", ...commonsCredit("Tatsuo Yamashita", "CC BY 2.0") }),
  // Watches
  gadget("casio-f91w-black", "watches-jewellery", "Casio", "F-91W-1", "Casio F-91W Digital Watch – Black", "The classic Casio digital watch with an alarm, a stopwatch, a light and a resin strap.", 2_995n, { Colour: "Black", ...commonsCredit("Raimond Spekking", "CC BY-SA 4.0", "background extended") }),
  gadget("galaxy-watch9-40mm", "watches-jewellery", "Samsung", "Galaxy Watch9", "Samsung Galaxy Watch9 40mm (Bluetooth)", "Samsung's 2026 smartwatch with health, sleep and running tracking. 40mm case, Bluetooth model.", 37_999n, commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  gadget("galaxy-watch-ultra2-47mm", "watches-jewellery", "Samsung", "Galaxy Watch Ultra2", "Samsung Galaxy Watch Ultra2 47mm (LTE)", "Samsung's toughest smartwatch, with a 47mm titanium case, LTE and certification for scuba diving.", 69_999n, commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  // Headsets
  gadget("apple-vision-pro-m5", "electronics", "Apple", "Apple Vision Pro (M5)", "Apple Vision Pro (M5) 256GB with Dual Knit Band", "Apple's spatial computer with the M5 chip and micro-OLED displays, worn with the Dual Knit Band.", 369_900n, { Storage: "256GB" }),
  // Cameras
  gadget("dji-osmo-pocket-3", "electronics", "DJI", "Osmo Pocket 3", "DJI Osmo Pocket 3 Gimbal Camera", "Pocket gimbal camera with a 1-inch sensor, 4K video at up to 120fps and a 2-inch rotating touchscreen.", 49_900n, commonsCredit("Kyu3a", "CC BY-SA 4.0")),
  gadget("fujifilm-x100vi-silver", "electronics", "Fujifilm", "X100VI", "Fujifilm X100VI Compact Camera – Silver", "Compact camera with a 40MP APS-C sensor, a fixed 23mm f/2 lens and in-body stabilisation.", 179_995n, { Colour: "Silver" }),
  gadget("fujifilm-x-m5-silver-kit", "electronics", "Fujifilm", "X-M5", "Fujifilm X-M5 with XC15-45mm Lens – Silver", "Small mirrorless camera with a 26MP APS-C sensor, sold as a kit with the XC15-45mm power zoom lens.", 99_900n, { Colour: "Silver", ...commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself") }),
  gadget("fujifilm-x-t50-black-kit", "electronics", "Fujifilm", "X-T50", "Fujifilm X-T50 with XC15-45mm Lens – Black", "Mirrorless camera with a 40MP APS-C sensor and in-body stabilisation, sold as a kit with the XC15-45mm lens.", 159_900n, { Colour: "Black", ...commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself") }),
  gadget("canon-powershot-v1", "electronics", "Canon", "PowerShot V1", "Canon PowerShot V1 Compact Camera", "Compact camera for video and vlogging with a 1.4-inch sensor and a 16–50mm equivalent f/2.8–4.5 zoom lens.", 97_900n, commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  gadget("sony-rx10-v", "electronics", "Sony", "RX10 V (DSC-RX10M5)", "Sony RX10 V Bridge Camera", "Bridge camera with a 1-inch sensor and a long built-in ZEISS zoom lens.", 229_800n, commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
  gadget("instax-mini-evo-cinema", "electronics", "Fujifilm", "instax mini Evo Cinema", "Fujifilm instax mini Evo Cinema", "Hybrid instant camera that records short video clips and prints photos on instax mini film.", 40_995n, commonsCredit("Kyu3a", "CC BY-SA 4.0", "cropped, placed on a blurred copy of itself")),
];
