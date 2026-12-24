import type { PrismaClient } from "@prisma/client";
import type { DraftItem } from "./drafts.js";
import { ELECTRONICS } from "./electronics.js";

/**
 * Gaming gear, plus flash drives and hard drives. Every price is one a US shop was asking for that exact item; where
 * each came from, and when, is in docs/gaming-price-sources.md. Prices move: check them again before making an item
 * active. Photos under a Creative Commons licence need their credit shown, so it is part of the specifications.
 * Items with no free photo show "No photo yet" (photo: null).
 */
export const GAMING_CATEGORY = { name: "Gaming", slug: "gaming" } as const;

const credit = (who: string, licence: string, changes = "resized") => ({ "Photo credit": `${who}, ${licence}, via Wikimedia Commons (${changes})` });
const item = (key: string, categorySlug: string, brand: string, model: string, title: string, description: string, priceMinor: bigint, photo: string | null, specs: Record<string, string>): DraftItem =>
  ({ sku: `GAM-${key}`, slug: `${key}-gam`, title, description, categorySlug, priceMinor, photo, brand, model, specs: { Condition: "New", ...specs } });
const game = (key: string, brand: string, model: string, title: string, description: string, priceMinor: bigint, photo: string | null, specs: Record<string, string> = {}) =>
  item(key, GAMING_CATEGORY.slug, brand, model, title, description, priceMinor, photo, specs);
const storage = (key: string, brand: string, model: string, title: string, description: string, priceMinor: bigint, photo: string | null, specs: Record<string, string>) =>
  item(key, "electronics", brand, model, title, description, priceMinor, photo, specs);

const DUALSENSE = "Wireless controller for PlayStation 5 with haptic feedback, adaptive triggers and a built-in microphone. Charges over USB-C.";
const XBOX_PAD = "Wireless controller for Xbox Series X|S, Xbox One and Windows PCs, with a share button and USB-C. Takes AA batteries.";
const SWITCH_LITE = "Handheld-only Nintendo Switch with a 5.5-inch screen and built-in controls. It does not connect to a TV.";
const STEAM_DECK = "Handheld gaming PC from Valve with a 7.4-inch HDR OLED screen. Plays games from your Steam library.";
const ULTRA_USB = "SanDisk Ultra USB 3.0 flash drive (pen drive) with a sliding cover. Reads at up to 130MB/s.";
const ULTRA_FLAIR = "SanDisk Ultra Flair USB 3.0 flash drive (pen drive) in a metal case. Reads at up to 150MB/s.";

export const GAMING: readonly DraftItem[] = [
  // PlayStation
  game("dualsense-white", "Sony", "CFI-ZCT1W", "Sony DualSense Wireless Controller for PS5 – White", DUALSENSE, 7_499n, "dualsense-white", { Colour: "White", ...credit("Alex Cochrane", "CC BY-SA 4.0") }),
  game("dualsense-midnight-black", "Sony", "CFI-ZCT1W", "Sony DualSense Wireless Controller for PS5 – Midnight Black", DUALSENSE, 7_499n, "dualsense-midnight-black", { Colour: "Midnight Black", ...credit("Chris Woodrich", "CC BY-SA 4.0") }),
  game("dualsense-cobalt-blue", "Sony", "CFI-ZCT1W", "Sony DualSense Wireless Controller for PS5 – Cobalt Blue", DUALSENSE, 7_499n, "dualsense-cobalt-blue", { Colour: "Cobalt Blue" }),
  game("dualsense-chroma-pearl", "Sony", "CFI-ZCT1W", "Sony DualSense Wireless Controller for PS5 – Chroma Pearl", `${DUALSENSE} Chroma Collection pearl finish.`, 7_999n, "dualsense-chroma-pearl", { Colour: "Chroma Pearl", ...credit("Sonson2", "CC BY-SA 4.0") }),
  game("dualsense-edge", "Sony", "CFI-ZCP1", "Sony DualSense Edge Wireless Controller for PS5", "Pro controller for PlayStation 5 with swappable stick caps and back buttons, adjustable triggers and a carrying case.", 19_999n, "dualsense-edge"),
  game("dualsense-charging-station", "Sony", "CFI-ZDS1", "Sony DualSense Charging Station", "Charges two DualSense controllers at once without a USB cable. Plugs into the wall.", 2_999n, null),
  game("playstation-portal", "Sony", "CFIJ-18000", "Sony PlayStation Portal Remote Player", "Handheld with an 8-inch screen and DualSense controls that plays your PS5 games over home Wi-Fi. Needs a PS5.", 19_999n, "playstation-portal", credit("ArlindoPereira", "CC BY 4.0")),
  game("pulse-3d-headset", "Sony", "CFI-ZWH1", "Sony PULSE 3D Wireless Headset for PS5", "Wireless headset tuned for PS5 3D audio, with two noise-cancelling microphones.", 9_999n, null),
  // Xbox
  game("xbox-series-x-1tb", "Microsoft", "Xbox Series X", "Microsoft Xbox Series X 1TB Console (Disc)", "Xbox Series X with a 4K Blu-ray disc drive and 1TB of storage. Comes with one wireless controller.", 79_999n, "xbox-series-x", { Storage: "1TB", "Disc drive": "Yes", ...credit("Der. Bellemer", "CC BY 4.0") }),
  game("xbox-series-x-digital-1tb", "Microsoft", "Xbox Series X Digital", "Microsoft Xbox Series X Digital Edition 1TB (White)", "Xbox Series X with 1TB of storage and no disc drive: games are downloaded. Comes with one wireless controller.", 74_999n, null, { Storage: "1TB", "Disc drive": "No", Colour: "Robot White" }),
  game("xbox-series-s-1tb", "Microsoft", "Xbox Series S", "Microsoft Xbox Series S 1TB Console (Carbon Black)", "Small, all-digital Xbox with 1TB of storage. No disc drive. Comes with one wireless controller.", 42_999n, null, { Storage: "1TB", "Disc drive": "No", Colour: "Carbon Black" }),
  game("xbox-controller-carbon-black", "Microsoft", "Xbox Wireless Controller", "Xbox Wireless Controller – Carbon Black", XBOX_PAD, 6_499n, "xbox-controller-carbon-black", { Colour: "Carbon Black", ...credit("uKER", "CC BY-SA 4.0", "cropped and resized") }),
  game("xbox-controller-robot-white", "Microsoft", "Xbox Wireless Controller", "Xbox Wireless Controller – Robot White", XBOX_PAD, 6_499n, "xbox-controller-robot-white", { Colour: "Robot White", ...credit("AsmodeanUnderscore", "CC BY 4.0", "cropped and resized") }),
  game("xbox-elite-series-2-core", "Microsoft", "Xbox Elite Series 2 Core", "Xbox Elite Wireless Controller Series 2 – Core", "Pro controller for Xbox and Windows with adjustable-tension sticks, trigger locks and up to 40 hours of battery.", 14_999n, "xbox-elite-series-2"),
  game("seagate-xbox-expansion-1tb", "Seagate", "STJR1000400", "Seagate Storage Expansion Card for Xbox Series X|S, 1TB", "Adds 1TB to an Xbox Series X or S. Plugs into the back of the console and plays Series X|S games straight from the card.", 19_999n, null, { Capacity: "1TB" }),
  // Nintendo
  game("switch-2", "Nintendo", "Nintendo Switch 2", "Nintendo Switch 2 Console", "Nintendo Switch 2 with a 7.9-inch 1080p screen, Joy-Con 2 controllers, the dock and 256GB of storage.", 49_999n, "switch-2", { Storage: "256GB", ...credit("PantheraLeo1359531", "CC BY 4.0") }),
  game("switch-oled-white", "Nintendo", "Nintendo Switch – OLED Model", "Nintendo Switch – OLED Model (White)", "Nintendo Switch with a 7-inch OLED screen, white Joy-Con, a dock with a LAN port and 64GB of storage.", 39_999n, "switch-oled-white", { Storage: "64GB", Colour: "White", ...credit("Evan0512", "CC BY-SA 4.0") }),
  game("switch-lite-grey", "Nintendo", "Nintendo Switch Lite", "Nintendo Switch Lite – Grey", SWITCH_LITE, 22_999n, "switch-lite-grey", { Colour: "Grey", ...credit("DYVER", "CC BY-SA 4.0") }),
  game("switch-lite-turquoise", "Nintendo", "Nintendo Switch Lite", "Nintendo Switch Lite – Turquoise", SWITCH_LITE, 22_999n, "switch-lite-turquoise", { Colour: "Turquoise", ...credit("KKPCW", "CC BY-SA 4.0") }),
  game("joy-con-2-pair", "Nintendo", "Joy-Con 2", "Nintendo Joy-Con 2 Pair for Switch 2", "A left and right Joy-Con 2 for Nintendo Switch 2. They attach with magnets and work as a mouse.", 9_499n, "joy-con-2", credit("PantheraLeo1359531", "CC BY 4.0")),
  game("switch-2-pro-controller", "Nintendo", "Nintendo Switch 2 Pro Controller", "Nintendo Switch 2 Pro Controller", "Full-size wireless controller for Nintendo Switch 2, with two back buttons and a headphone jack.", 8_499n, "switch-2-pro-controller", credit("茅野ふたば", "CC BY-SA 4.0")),
  game("joy-con-2-charging-grip", "Nintendo", "Joy-Con 2 Charging Grip", "Nintendo Joy-Con 2 Charging Grip", "Holds both Joy-Con 2 like one controller and charges them while you play.", 3_999n, null),
  game("sandisk-microsd-switch-256gb", "SanDisk", "SDSQXAO-256G", "SanDisk 256GB microSDXC Card for Nintendo Switch", "Nintendo-licensed microSD card that adds 256GB to a Nintendo Switch, OLED or Lite.", 5_299n, null, { Capacity: "256GB" }),
  game("sandisk-microsd-express-switch-2-256gb", "SanDisk", "microSD Express for Nintendo Switch 2", "SanDisk 256GB microSD Express Card for Nintendo Switch 2", "Nintendo-licensed microSD Express card that adds 256GB to a Nintendo Switch 2. Switch 2 games cannot run from ordinary microSD cards.", 5_999n, "sandisk-microsd-express-switch-2-256gb", { Capacity: "256GB", ...credit("Kyu3a", "CC BY-SA 4.0") }),
  game("switch-pro-controller", "Nintendo", "HAC-013", "Nintendo Switch Pro Controller", "Full-size wireless controller for the original Nintendo Switch, OLED and Lite, with motion controls, HD rumble and up to 40 hours per charge.", 7_999n, "switch-pro-controller"),
  game("joy-con-charging-grip", "Nintendo", "HAC-012", "Nintendo Joy-Con Charging Grip (Switch)", "Holds a pair of original Joy-Con like one controller and charges them over USB-C while you play. Joy-Con not included; does not fit Joy-Con 2.", 2_999n, "joy-con-charging-grip"),
  // PC and handheld
  game("steam-deck-oled-512gb", "Valve", "Steam Deck OLED", "Valve Steam Deck OLED 512GB", STEAM_DECK, 78_900n, "steam-deck-oled", { Storage: "512GB", ...credit("SparklesTrainNerd", "CC BY-SA 4.0") }),
  game("steam-deck-oled-1tb", "Valve", "Steam Deck OLED", "Valve Steam Deck OLED 1TB", `${STEAM_DECK} The 1TB model has an anti-glare screen.`, 94_900n, "steam-deck-oled", { Storage: "1TB", ...credit("SparklesTrainNerd", "CC BY-SA 4.0") }),
  game("logitech-f310", "Logitech", "F310", "Logitech F310 Wired Gamepad for PC", "Wired USB gamepad for Windows PCs, with a 1.8m cable and a console-style layout.", 2_499n, "logitech-f310", credit("FreeMediaKid!", "CC BY 4.0", "cropped and resized")),
  game("meta-quest-3s", "Meta", "Quest 3S", "Meta Quest 3S 128GB VR Headset", "Standalone mixed-reality headset with two Touch Plus controllers. Plays games without a PC or console.", 29_699n, "meta-quest-3s", { Storage: "128GB", ...credit("Jakub T. Jankiewicz", "CC BY-SA 4.0", "background extended") }),
  game("playstation-vr2", "Sony", "CFI-ZVR1", "Sony PlayStation VR2 Headset", "VR headset for PS5 with two Sense controllers, 4K HDR OLED screens and eye tracking. Plugs into the PS5 with one USB-C cable.", 39_999n, "playstation-vr2", credit("ArlindoPereira", "CC BY 4.0", "placed on a blurred copy of itself")),
  game("logitech-g29", "Logitech", "G29 Driving Force", "Logitech G29 Driving Force Racing Wheel and Pedals (PS5, PS4, PC)", "Force-feedback racing wheel with a leather rim, steel paddle shifters and a three-pedal set.", 29_999n, "logitech-g29", credit("Antoineets", "CC BY-SA 4.0", "placed on a blurred copy of itself")),
  game("xbox-adaptive-controller", "Microsoft", "Xbox Adaptive Controller", "Microsoft Xbox Adaptive Controller", "Controller for gamers with limited mobility: two large buttons and 19 sockets for switches, buttons and joysticks. Works with Xbox and Windows PCs.", 9_999n, "xbox-adaptive-controller", credit("Geni", "CC BY-SA 4.0", "placed on a blurred copy of itself")),
  game("hyperx-cloud-ii", "HyperX", "Cloud II", "HyperX Cloud II Gaming Headset – Black/Red", "Wired gaming headset with virtual 7.1 surround sound, memory-foam ear cushions and a detachable microphone. Works with PC, PS5, Xbox and Switch.", 9_999n, null),
  game("wd-black-sn850x-1tb-heatsink", "WD", "WDS100T2XHE", "WD_BLACK SN850X 1TB NVMe SSD with Heatsink (PS5 and PC)", "PCIe Gen4 M.2 SSD with a heatsink. Adds 1TB to a PS5 or a desktop PC. Reads at up to 7,300MB/s.", 29_999n, null, { Capacity: "1TB" }),
  // flash drives and hard drives
  storage("sandisk-ultra-usb3-64gb", "SanDisk", "SDCZ48-064G", "SanDisk Ultra 64GB USB 3.0 Flash Drive", ULTRA_USB, 1_296n, "sandisk-ultra-usb3", { Capacity: "64GB", ...credit("Korail2012", "CC BY-SA 3.0") }),
  storage("sandisk-ultra-usb3-128gb", "SanDisk", "SDCZ48-128G", "SanDisk Ultra 128GB USB 3.0 Flash Drive", ULTRA_USB, 1_999n, "sandisk-ultra-usb3", { Capacity: "128GB", ...credit("Korail2012", "CC BY-SA 3.0") }),
  storage("sandisk-ultra-usb3-256gb", "SanDisk", "SDCZ48-256G", "SanDisk Ultra 256GB USB 3.0 Flash Drive", ULTRA_USB, 5_129n, "sandisk-ultra-usb3", { Capacity: "256GB", ...credit("Korail2012", "CC BY-SA 3.0") }),
  storage("sandisk-ultra-flair-128gb", "SanDisk", "SDCZ73-128G", "SanDisk Ultra Flair 128GB USB 3.0 Flash Drive", ULTRA_FLAIR, 1_788n, "sandisk-ultra-flair", { Capacity: "128GB", ...credit("ScienceOS", "CC BY 4.0") }),
  storage("sandisk-ultra-flair-256gb", "SanDisk", "SDCZ73-256G", "SanDisk Ultra Flair 256GB USB 3.0 Flash Drive", ULTRA_FLAIR, 4_499n, "sandisk-ultra-flair", { Capacity: "256GB", ...credit("ScienceOS", "CC BY 4.0") }),
  storage("wd-elements-2tb", "WD", "WDBU6Y0020BBK", "WD Elements 2TB Portable External Hard Drive", "Pocket-size USB 3.0 hard drive for backups, films and game storage. Works with Windows; Mac needs reformatting.", 8_900n, "wd-elements-2tb", { Capacity: "2TB", ...credit("Fastily", "CC BY-SA 4.0") }),
  storage("seagate-expansion-2tb", "Seagate", "STKM2000400", "Seagate Expansion 2TB Portable External Hard Drive", "Pocket-size USB 3.0 hard drive. Plug in and drag files across; includes Rescue data recovery.", 9_599n, "seagate-expansion-2tb", { Capacity: "2TB" }),
  storage("samsung-t7-1tb", "Samsung", "MU-PC1T0T", "Samsung T7 1TB Portable SSD", "Palm-size USB-C solid-state drive with an aluminium case. Reads at up to 1,050MB/s.", 14_999n, null, { Capacity: "1TB" }),
  storage("samsung-t7-2tb", "Samsung", "MU-PC2T0T", "Samsung T7 2TB Portable SSD", "Palm-size USB-C solid-state drive with an aluminium case. Reads at up to 1,050MB/s.", 28_455n, null, { Capacity: "2TB" }),
  storage("samsung-t7-shield-4tb", "Samsung", "MU-PE4T0S", "Samsung T7 Shield 4TB Portable SSD – Black", "Rugged USB-C solid-state drive with a rubber case, rated IP65 against dust and water. Reads at up to 1,050MB/s.", 40_499n, "samsung-t7-shield-4tb", { Capacity: "4TB", Colour: "Black", ...credit("Dinkun Chen", "CC BY-SA 4.0") }),
  storage("wd-black-sn850x-8tb", "WD", "WDS800T2X0E", "WD_BLACK SN850X 8TB NVMe SSD", "PCIe Gen4 M.2 SSD without a heatsink, for desktop PCs and laptops. Reads at up to 7,200MB/s.", 84_999n, "wd-black-sn850x-8tb", { Capacity: "8TB", ...credit("4300streetcar", "CC BY 4.0") }),
  storage("sandisk-ultra-microsd-32gb", "SanDisk", "SDSQUA4-032G", "SanDisk Ultra 32GB microSDHC Card", "Class 10, A1 microSD card for phones, tablets and cameras. Reads at up to 120MB/s.", 1_850n, "sandisk-ultra-microsd-32gb", { Capacity: "32GB", ...credit("Paowee", "CC BY-SA 4.0") }),
];

/** The PlayStations added with the laptops belong under Gaming too. */
export const CONSOLE_SKUS = ELECTRONICS.filter((e) => e.categorySlug === GAMING_CATEGORY.slug).map((e) => e.sku);

/** Makes the Gaming category if it is missing and moves the PlayStations into it. Safe to run twice. */
export async function setUpGaming(prisma: PrismaClient, iconUrl: string | null): Promise<{ moved: number }> {
  const gaming = await prisma.category.upsert({
    where: { slug: GAMING_CATEGORY.slug },
    update: {},
    create: { ...GAMING_CATEGORY, iconUrl, sort: 108 },
  });
  const { count } = await prisma.product.updateMany({
    where: { variants: { some: { sku: { in: CONSOLE_SKUS } } }, categoryId: { not: gaming.id } },
    data: { categoryId: gaming.id },
  });
  return { moved: count };
}
