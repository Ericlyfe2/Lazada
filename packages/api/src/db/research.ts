/**
 * What was found out about the console, laptop and jewellery items: competitor prices (reference only, never a cost)
 * and what each picture really shows. No supplier cost is here because none is known: each price stays "pending" until
 * the owner enters their supplier's figure and confirms it. Sources: docs/electronics-price-sources.md.
 */
import type { PrismaClient } from "@prisma/client";
import { NO_PHOTO_URL, demoPhotoUrls } from "./demoPhotos.js";
import { ELECTRONICS } from "./electronics.js";
import { JEWELLERY, jewellerySku } from "./jewellery.js";

const CHECKED = "2026-12-20";
const SONY = "https://direct.playstation.com/en-us/hardware/ps5";
const BACK_MARKET = "https://www.backmarket.com/en-us/c/black-friday/ps4-deals";

/** [US cents, seller, page, date the page states or null] */
type Competitor = readonly [bigint, string, string, string | null];

export const COMPETITORS: Readonly<Record<string, Competitor>> = {
  "ELC-ps5-slim-1tb": [64_900n, "PlayStation Direct", SONY, null],
  "ELC-ps5-digital-825gb": [59_900n, "PlayStation Direct", SONY, null],
  "ELC-ps5-pro-2tb": [89_900n, "PlayStation Direct", SONY, null],
  "ELC-ps4-500gb-refurbished": [37_600n, "Back Market", BACK_MARKET, "2026-11-01"],
  "ELC-ps4-slim-500gb-refurbished": [26_200n, "Back Market", BACK_MARKET, "2026-11-01"],
  "ELC-ps4-slim-1tb-refurbished": [28_300n, "Back Market", BACK_MARKET, "2026-11-01"],
  "ELC-ps4-pro-1tb-refurbished": [38_700n, "Back Market", BACK_MARKET, "2026-11-01"],
  "ELC-rog-strix-g16-5070ti": [229_999n, "Best Buy regular price (reported by Tom's Hardware)", "https://www.tomshardware.com/live/news/best-cyber-monday-gaming-laptop-deals-2026", "2026-12-01"],
  "ELC-hp-hyperx-omen-15-5070": [238_900n, "List price (reported by MIXED News)", "https://mixed-news.com/en/hp-hyperx-omen-15-rtx-5070-ryzen-9-16gb-walmart-deal/", "2026-12-03"],
  "ELC-msi-katana-15-hx-5070": [216_340n, "Amazon US (reported by Smartprix)", "https://us.smartprix.com/laptops/msi-katana-15-hx-b14wgk-016us-gaming-laptop-ppd1ubqn0fdj", null],
  "ELC-alienware-16-aurora-4050": [119_999n, "Dell", "https://www.dell.com/en-us/shop/laptop-computers/spd/alienware16auroraac16250", null],
  "ELC-razer-blade-16-5080": [399_999n, "Razer", "https://www.razer.com/gaming-laptops/razer-blade-16/RZ09-05818EN3-R3U1", null],
  "ELC-razer-blade-16-5070ti": [349_999n, "Amazon US (reported by TechStories India)", "https://techstoriesindia.com/razer-blade-16-2026-rz09-05819en9-r3u1-gaming-laptop-price-specs-amazon/", "2026-12-15"],
};

/** Things that do not add up and want a person before the price is confirmed. */
const REVIEW: Readonly<Record<string, string>> = {
  "ELC-alienware-16-aurora-4050": "Dell's page gives two different screen descriptions and also says sold out. Confirm with your supplier.",
};

export interface Research { sku: string; competitor: Competitor | null; photo: string; imageStatus: "EXACT" | "GENERIC"; imageSource: string; reviewNote: string }

export const RESEARCH: readonly Research[] = [
  ...ELECTRONICS.map((e): Research => {
    const drawn = e.photo!.endsWith("-illustration");
    return {
      sku: e.sku, competitor: COMPETITORS[e.sku] ?? null, photo: e.photo!, reviewNote: REVIEW[e.sku] ?? "",
      imageStatus: drawn ? "GENERIC" : "EXACT",
      imageSource: drawn ? "Illustration drawn for this shop; not a photograph" : "Wikimedia Commons (docs/demo-photo-credits.md)",
    };
  }),
  ...JEWELLERY.map((j): Research => ({ sku: jewellerySku(j.item), competitor: null, photo: j.item, imageStatus: "GENERIC", imageSource: "Free-licence photo of a similar piece (docs/demo-photo-credits.md)", reviewNote: "" })),
];

export interface Recorded { recorded: number; kept: number; pictures: number; missing: number; hidden: number }

/**
 * Writes the research onto the products that have these SKUs. A product that already has a pricing record is left as
 * it is, and a picture is only put where there was none. With `unpublishUnverified`, listed items whose cost is not
 * confirmed are taken off sale (back to draft).
 */
export async function recordResearch(prisma: PrismaClient, opts: { unpublishUnverified?: boolean } = {}): Promise<Recorded> {
  const out: Recorded = { recorded: 0, kept: 0, pictures: 0, missing: 0, hidden: 0 };
  for (const r of RESEARCH) {
    const variant = await prisma.productVariant.findUnique({ where: { sku: r.sku }, select: { product: { select: { id: true, status: true, pricing: true, images: true } } } });
    if (!variant) { out.missing++; continue; }
    const p = variant.product;
    let verified = Boolean(p.pricing?.costVerifiedAt);
    if (p.pricing) out.kept++;
    else {
      await prisma.productPricing.create({
        data: {
          productId: p.id, imageStatus: r.imageStatus, imageSource: r.imageSource, reviewNote: r.reviewNote,
          ...(r.competitor
            ? {
                competitorPriceMinor: r.competitor[0], competitorName: r.competitor[1], competitorUrl: r.competitor[2],
                competitorPageDate: r.competitor[3] ? new Date(r.competitor[3]) : null, competitorCheckedAt: new Date(CHECKED),
              }
            : {}),
        },
      });
      out.recorded++;
      verified = false;
    }
    const url = demoPhotoUrls(r.photo, 0)[0];
    if (url && p.images.length === 1 && p.images[0]!.url === NO_PHOTO_URL) {
      await prisma.productImage.update({ where: { id: p.images[0]!.id }, data: { url } });
      out.pictures++;
    }
    if (opts.unpublishUnverified && !verified && p.status === "ACTIVE") {
      await prisma.product.update({ where: { id: p.id }, data: { status: "DRAFT" } });
      out.hidden++;
    }
  }
  return out;
}
