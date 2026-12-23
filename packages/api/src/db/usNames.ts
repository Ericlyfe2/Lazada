import type { PrismaClient } from "@prisma/client";
import { DISPLAY_NAME, SELLERS, slugify } from "./catalog.js";
import { DEMO_PHOTOS, demoPhotoUrls } from "./demoPhotos.js";

/**
 * The live database was filled from the Ghana catalogue before the US edition (9f158dc) renamed it in code. This brings
 * those rows in line with what the seed makes now: shop names, links and cities, product titles and links (the
 * DISPLAY_NAME list), and the generated descriptions. People's own data (addresses, phone numbers) is never touched.
 */

/** The old Ghana shops, in the same order as SELLERS, which replaced them one for one. */
const OLD_SHOPS = ["Accra Mega Mall", "Kumasi Tech Hub", "Glow Ghana Official", "HomeStar Appliances", "Adinkra Fashion House", "Cape Coast Crafts", "Takoradi Traders", "Northern Fresh Foods", "Osu Beauty Bar", "Tema Gadget Store", "Kejetia Bags", "Sporty GH"] as const;

/** Other shops that only had a Ghana city: oraimo and the shops left by browser-test runs. */
const OTHER_CITY: Readonly<Record<string, string>> = { Accra: "Austin, TX", Kumasi: "Atlanta, GA", Tema: "Dallas, TX" };

export const SHOP_RENAMES = OLD_SHOPS.map((oldName, i) => ({ oldSlug: slugify(oldName), ...SELLERS[i]!, slug: slugify(SELLERS[i]!.name) }));

/** Longest names first, so "Gari 5kg" is not half-replaced by a shorter name inside it. */
const NOUNS = Object.entries(DISPLAY_NAME).sort((a, b) => b[0].length - a[0].length);

export function usTitle(title: string): string {
  for (const [old, now] of NOUNS) if (title.includes(old)) return title.replace(old, now);
  return title;
}

/** Keeps the slug's unique tail (e.g. "-s-543") and swaps the part made from the title. Null if it was made another way. */
export function usSlug(slug: string, oldTitle: string, newTitle: string): string | null {
  const head = slugify(oldTitle);
  return slug.startsWith(head) ? slugify(newTitle) + slug.slice(head.length) : null;
}

export interface UsRenameResult { shops: number; cities: number; titles: number; slugs: number; descriptions: number; photos: number; leftOver: string[] }

/** A demo photo whose picture was replaced (a new hash in DEMO_PHOTOS), e.g. the kente cloth shown for "Patterned Shirt". */
function stalePhoto(url: string): string | null {
  const m = /\/product-images\/demo\/([a-z0-9-]+)-([0-9a-f]{8})\.jpg$/.exec(url);
  const hashes = m ? DEMO_PHOTOS[m[1]!] : undefined;
  return m && hashes && !hashes.includes(m[2]!) ? m[1]! : null;
}

class DryRun extends Error { constructor(readonly result: UsRenameResult) { super("dry run"); } }

/** With `dryRun`, does all the work and reports it, then rolls it back. */
export async function renameToUs(prisma: PrismaClient, opts: { dryRun?: boolean } = {}): Promise<UsRenameResult> {
  try {
  return await prisma.$transaction(async (tx) => {
    const result: UsRenameResult = { shops: 0, cities: 0, titles: 0, slugs: 0, descriptions: 0, photos: 0, leftOver: [] };
    const oldShop = new Map<string, { name: string; city: string }>(); // seller id -> name and city before this ran
    for (const s of await tx.seller.findMany({ select: { id: true, slug: true, name: true, city: true } })) {
      oldShop.set(s.id, { name: s.name, city: s.city ?? "" });
      const rename = SHOP_RENAMES.find((r) => r.oldSlug === s.slug);
      // HomeStar Appliances kept its name, so only its city tells an old row from a renamed one.
      if (rename && (rename.name !== s.name || rename.city !== s.city)) {
        if (await tx.seller.findFirst({ where: { slug: rename.slug, id: { not: s.id } }, select: { id: true } })) throw new Error(`A shop called ${rename.slug} already exists; changed nothing`);
        await tx.seller.update({ where: { id: s.id }, data: { name: rename.name, slug: rename.slug, city: rename.city, logoUrl: `https://picsum.photos/seed/seller-${rename.slug}/120/120` } });
        result.shops++;
      } else if (s.city && OTHER_CITY[s.city] !== undefined) {
        await tx.seller.update({ where: { id: s.id }, data: { city: OTHER_CITY[s.city]! } });
        result.cities++;
      }
    }
    const shops = new Map((await tx.seller.findMany({ select: { id: true, name: true, city: true } })).map((s) => [s.id, s]));
    for (const p of await tx.product.findMany({ select: { id: true, title: true, slug: true, description: true, sellerId: true } })) {
      const title = usTitle(p.title);
      const before = oldShop.get(p.sellerId)!, now = shops.get(p.sellerId)!;
      const data: { title?: string; slug?: string; description?: string } = {};
      if (title !== p.title) {
        data.title = title;
        const slug = usSlug(p.slug, p.title, title);
        if (slug) data.slug = slug; else result.leftOver.push(`slug ${p.slug}`);
      }
      // Only the sentence the generator wrote is rewritten; anything a person typed is reported instead.
      if (p.description === `${p.title} from ${before.name}. Genuine quality, shipped from ${before.city}.` || p.description === `${p.title} from ${before.name}. Genuine quality, ships from ${before.city}.`) {
        const description = `${title} from ${now.name}. Genuine quality, ships from ${now.city}.`;
        if (description !== p.description) data.description = description;
      }
      if (data.title) result.titles++;
      if (data.slug) result.slugs++;
      if (data.description) result.descriptions++;
      if (Object.keys(data).length) await tx.product.update({ where: { id: p.id }, data });
    }
    const stale = new Map<string, string>(); // product id -> photo key
    for (const i of await tx.productImage.findMany({ where: { url: { contains: "/product-images/demo/" } }, select: { productId: true, url: true } })) {
      const key = stalePhoto(i.url);
      if (key) stale.set(i.productId, key);
    }
    for (const [productId, key] of stale) {
      await tx.productImage.deleteMany({ where: { productId } });
      await tx.productImage.createMany({ data: demoPhotoUrls(key, 0).map((url, sort) => ({ productId, url, sort })) });
      result.photos++;
    }
    for (const c of await tx.category.findMany({ select: { id: true, iconUrl: true } })) {
      const key = c.iconUrl ? stalePhoto(c.iconUrl) : null;
      if (key) await tx.category.update({ where: { id: c.id }, data: { iconUrl: demoPhotoUrls(key, 0)[0]! } });
    }
    const ghana = /ghana|accra|kumasi|takoradi|tamale|cape coast|adinkra|kejetia|kente|ankara|jollof|\bgari\b|tom brown/i;
    for (const p of await tx.product.findMany({ select: { slug: true, title: true, description: true } })) {
      if (ghana.test(`${p.title} ${p.description ?? ""}`)) result.leftOver.push(`product ${p.slug}`);
    }
    for (const s of await tx.seller.findMany({ select: { slug: true, name: true, city: true } })) {
      if (ghana.test(`${s.name} ${s.city ?? ""}`) || /\btema\b|\bosu\b|sporty gh/i.test(`${s.name} ${s.city ?? ""}`)) result.leftOver.push(`shop ${s.slug}`);
    }
    if (opts.dryRun) throw new DryRun(result);
    return result;
  }, { timeout: 600_000, maxWait: 30_000 });
  } catch (e) {
    if (e instanceof DryRun) return e.result;
    throw e;
  }
}
