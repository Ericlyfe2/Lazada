/**
 * Photos for the demo catalogue: public-domain or CC0 pictures of the item each title names,
 * cropped to 600x600 and kept in the project's public bucket. Sources: docs/demo-photo-credits.md.
 * Keys are the item name as a slug; values are the content hashes in the file names.
 */
const BASE = "https://br-tiny-thunder-aq0xn1qb.storage.c-8.us-east-1.aws.neon.tech/product-images/demo";

export const DEMO_PHOTOS: Readonly<Record<string, readonly string[]>> = {
  "smartphone-128gb": ["a81a5250", "335dd05b"],
  "android-tablet-10": ["743f0956"],
  "power-bank-20000mah": ["e9297878", "7798e4ba", "8446ffd2"],
  "wireless-earbuds": ["557660d5", "68f9e1aa"],
  "phone-case": ["1dc49b62", "99fed610", "25e3c313"],
  "fast-charger-65w": ["3c6ba953", "dcd3430a", "3fa7b56a"],
  "smart-watch": ["9ec70143", "6573b0fa", "fda7ac86"],
  "bluetooth-speaker": ["2e79da30", "f816b98d", "0478fb41"],
  "screen-protector": ["28d4247f"],
  "usb-c-cable-2m": ["5bec17bb", "1ce65a99", "8a9eb5bf"],
  "shea-butter-500g": ["0f5cd5f4"],
  "black-soap-bar": ["349b7970", "636130a0", "d1751ed3"],
  "hair-growth-oil": ["2b146af4", "a338e3a1", "61d03d9a"],
  "face-serum-30ml": ["13ca1736", "24c747b7"],
  "lip-gloss-set": ["62f88416", "eecef8b9"],
  "eau-de-parfum-50ml": ["a69589bb"],
  "body-lotion-400ml": ["af8d49f7"],
  "hair-dryer": ["521289b8", "13537bcd"],
  "makeup-brush-set": ["b3d559d6", "cd0a69b8", "779bb809"],
  "sunscreen-spf50": ["4e61fdf4", "5d41c49f"],
  "standing-fan-16": ["294f88ef", "96f2defd"],
  "electric-kettle-1-8l": ["e4f85853", "d5c65aac", "e7c805ef"],
  "blender-1-5l": ["208b81b7", "1b07288c", "dc346045"],
  "rice-cooker-5l": ["4633a0d9", "b8626ebb"],
  "washing-machine-twin-tub": ["94f9d562"],
  "gas-cooker-4-burner": ["ab036be2", "8175e70d", "f43b08fe"],
  "microwave-oven-20l": ["ec633717", "4454167e", "cd1dcd5a"],
  "steam-iron": ["eb182ee0"],
  "deep-freezer-200l": ["dbd57381"],
  "air-fryer-4l": ["049abea0"],
  "kente-print-shirt": ["08ecea3c"],
  "ankara-dress": ["b5349cf0"],
  "cargo-trousers": ["f76e2cdd", "18c37ec0"],
  "running-sneakers": ["6420d524", "cef94f67", "952d09e1"],
  "leather-sandals": ["c07a3833", "bbf3686a", "2c1f4b2f"],
  "cotton-t-shirt-pack": ["c6f89887", "60601886", "dbeb3d14"],
  "denim-jacket": ["47fa3239", "080174ae"],
  "church-hat": ["4ad24c88", "1a9b01fe"],
  "slim-fit-jeans": ["2ecdf451", "8eb1a31d"],
  "hoodie": ["4e5d3c9b", "50d92e7a"],
  "palm-oil-1l": ["3ca202e4", "e405bdeb"],
  "jollof-rice-spice-mix": ["e3f3c10d", "73cadf57", "f9cee82d"],
  "gari-5kg": ["39bbd655"],
  "tom-brown-cereal-1kg": ["642d8376", "88e722c8"],
  "cocoa-powder-500g": ["801e7d65", "5ba51db6"],
  "sunflower-oil-3l": ["29ef573d"],
  "basmati-rice-5kg": ["73f590c4", "d4b2fecc"],
  "tinned-tomato-paste-6pk": ["08b21128", "f02bf766"],
  "ghana-honey-500ml": ["8f5b1ac9", "02b14916", "d64c6a3f"],
  "plantain-chips-12pk": ["a44ac6d2", "80804f4b"],
  "leather-tote-bag": ["4908afac", "f6ce04bb"],
  "crossbody-bag": ["caf81f5b", "277a4cb5"],
  "laptop-backpack": ["793b396b", "56f4af68"],
  "beaded-necklace": ["0ab732cc", "585f215f", "115b2a1c"],
  "wrist-watch": ["027adf37", "c7d963fe", "ea65ef85"],
  "sunglasses": ["5b3f4c6a", "21e23ca9", "ac562681"],
  "leather-belt": ["efc4c97a", "9a1da22c", "3684221f"],
  "travel-duffel-bag": ["7a34db74"],
  "wallet": ["f7cc2d4c", "39df3963"],
  "cap": ["6f18bd7e", "3ba0bf6b"],
  "non-stick-pan-28cm": ["c671cf5b", "76ab4dcf"],
  "cooking-pot-set": ["8a69294a", "3a9c8f74"],
  "food-flask-1l": ["6a79817e", "e5898bc9", "9c02f92a"],
  "cutlery-set-24pc": ["050ce44a", "171b36a1"],
  "mortar-and-pestle": ["ca038ec1", "64701383", "8311fdcc"],
  "dinner-plate-set": ["0c547f51", "cb994176"],
  "knife-set-6pc": ["5ee50c74", "b9b3f15d"],
  "food-storage-containers-10pc": ["dd4c81e1", "b0afdb47"],
  "water-dispenser": ["7928c64a", "266910e5"],
  "chopping-board": ["e889382b", "e6a9a204"],
  "sketchbook-b5": ["1a681b34", "df5d1fbd", "4ffca8af"],
  "football-size-5": ["ef91e497", "737c9890", "73fe41ef"],
  "yoga-mat": ["d502d9cb", "b42518ac"],
  "skipping-rope": ["ea9c77af", "49d8fc6e", "a6a1e69b"],
  "gel-pen-pack-12": ["3c306c2b", "ff790fc1", "002b947c"],
  "dumbbell-set-10kg": ["c31eee7f", "d7a5e132", "32fcc2ec"],
  "school-backpack": ["d29a8abf"],
  "resistance-bands-set": ["70f0f4b1"],
  "notebook-pack-5": ["3d525afb", "ce2d72af", "b2872d2f"],
  "badminton-racket-pair": ["715a1611", "632340d5", "835268bb"],
  // consoles and laptops (db/electronics.ts)
  "ps4": ["5f5ec187", "e7daaf8b"],
  "ps4-slim": ["89f90329"],
  "ps4-pro": ["a734a26e"],
  "ps5-pro": ["e8c74046"],
  "rog-strix-g16": ["c61559e0"],
  // the PS5 Slim photo, and labelled illustrations for models with no free photo
  "ps5-digital-illustration": ["42f2ae75"],
  "alienware-16-aurora-illustration": ["e71a8919"],
  "hp-omen-15-illustration": ["4abd6ea7"],
  "msi-katana-15-illustration": ["55db8b39"],
  "razer-blade-16-5080-illustration": ["23d94be4"],
  "razer-blade-16-5070ti-illustration": ["90cd1fdb"],
  "ps5-slim": ["0e1b1b5f"],
  // jewellery (db/jewellery.ts)
  "pink-stone-halo-ring": ["e6255db0"],
  "blue-stone-cocktail-ring": ["626cb7c4"],
  "two-tone-band-ring": ["56792bad"],
  "clear-stone-ring-set": ["4838a2d7"],
  "clear-stone-solitaire-ring": ["3e5882cc"],
  "classic-band-ring": ["abf55096"],
  "matching-band-rings-pair": ["ddd1a2ef", "70f32e15"],
  "blue-stone-pendant-necklace": ["dfa5dbfd"],
  "bird-charm-necklace": ["a5706b97"],
  "purple-crystal-point-necklace": ["184626fa", "4d4ace0e"],
  "turquoise-color-point-necklace": ["019d0324", "3d052767"],
  "pearl-style-strand-necklace": ["f6d76103"],
  "red-stone-halo-pendant-necklace": ["57ad283d"],
  "green-stone-chip-necklace": ["d0672b17"],
  "disc-link-bracelet": ["613a061a"],
  "textured-bangle-pair": ["400fdfbf"],
  "turquoise-color-bangle-set": ["050318dd"],
  "silk-thread-bangle-set-blue": ["e7f7b8c7"],
  "silk-thread-bangle-set-purple": ["f310972d"],
  "charm-bracelet": ["edd4371d"],
  "bead-drop-earrings": ["7eb4f3c3"],
  "green-stone-cufflinks": ["01355f57"],
  "red-stone-cufflinks": ["e962b576"],
};

/** Shown for a product that was added without a photo. */
export const NO_PHOTO_URL = `${BASE}/no-photo-4733d235.jpg`;

/** The 360px copy of one of these pictures, kept under card/. Null for any other address. */
export function demoCardUrl(url: string): string | null {
  return url.startsWith(`${BASE}/`) ? `${BASE}/card/${url.slice(BASE.length + 1)}` : null;
}

/** The photos of one item, starting at a different one per product so a grid does not repeat itself. */
export function demoPhotoUrls(item: string, n: number): string[] {
  const hashes = DEMO_PHOTOS[item] ?? [];
  return hashes.map((_, i) => `${BASE}/${item}-${hashes[(n + i) % hashes.length]}.jpg`);
}

const CATEGORY_ITEM: Readonly<Record<string, string>> = {
  "phones-tablets": "smartphone-128gb",
  beauty: "face-serum-30ml",
  appliances: "blender-1-5l",
  fashion: "ankara-dress",
  groceries: "ghana-honey-500ml",
  bags: "leather-tote-bag",
  kitchen: "mortar-and-pestle",
  sports: "football-size-5",
};

export function categoryIconUrl(category: string): string {
  return demoPhotoUrls(CATEGORY_ITEM[category] ?? "", 0)[0] ?? NO_PHOTO_URL;
}
