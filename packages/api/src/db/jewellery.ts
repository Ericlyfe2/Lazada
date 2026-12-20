import type { DraftItem } from "./drafts.js";

/**
 * Jewellery for the Watches & Jewellery category. The photos are public-domain or CC0 pictures of this kind of piece
 * (docs/demo-photo-credits.md), not of stock anybody holds, so titles and descriptions say only what the picture shows:
 * no metal, carat or gemstone is claimed. Prices are suggestions for the owner to replace.
 */
export interface JewelleryItem { item: string; title: string; shows: string; suggestedCents: bigint }

export const JEWELLERY: readonly JewelleryItem[] = [
  { item: "pink-stone-halo-ring", title: "Pink Stone Halo Ring", shows: "Ring with a large round pink stone inside a halo of small clear stones.", suggestedCents: 3_999n },
  { item: "blue-stone-cocktail-ring", title: "Blue Stone Cocktail Ring", shows: "Statement ring with a pointed oval blue stone, framed by small clear stones.", suggestedCents: 4_499n },
  { item: "clear-stone-solitaire-ring", title: "Clear Stone Solitaire Ring", shows: "Slim ring with a single round clear stone.", suggestedCents: 3_499n },
  { item: "clear-stone-ring-set", title: "Clear Stone Ring Set", shows: "Ring with a raised round clear stone, worn with a matching stone-set band.", suggestedCents: 4_999n },
  { item: "two-tone-band-ring", title: "Two-Tone Band Ring", shows: "Band with a silver-colored center and gold-colored edges.", suggestedCents: 2_499n },
  { item: "classic-band-ring", title: "Classic Gold-Tone Band Ring", shows: "Plain, polished gold-colored band.", suggestedCents: 1_999n },
  { item: "matching-band-rings-pair", title: "Matching Band Rings, Pair", shows: "Two matching gold-colored bands in different sizes.", suggestedCents: 3_499n },
  { item: "blue-stone-pendant-necklace", title: "Blue Stone Pendant Necklace", shows: "Faceted triangular blue stone on a fine gold-colored chain.", suggestedCents: 2_999n },
  { item: "red-stone-halo-pendant-necklace", title: "Red Stone Halo Pendant Necklace", shows: "Oval red stone in a halo of small clear stones, on a gold-colored chain.", suggestedCents: 3_999n },
  { item: "bird-charm-necklace", title: "Bird Charm Necklace", shows: "Fine gold-colored chain with a small flying-bird charm.", suggestedCents: 1_799n },
  { item: "purple-crystal-point-necklace", title: "Purple Crystal Point Necklace", shows: "Purple point-shaped pendant on a fine silver-colored chain.", suggestedCents: 1_699n },
  { item: "turquoise-color-point-necklace", title: "Turquoise-Color Point Necklace", shows: "Turquoise-colored point-shaped pendant on a fine silver-colored chain.", suggestedCents: 1_699n },
  { item: "pearl-style-strand-necklace", title: "Pearl-Style Strand Necklace", shows: "Single strand of round, white pearl-style beads.", suggestedCents: 2_999n },
  { item: "green-stone-chip-necklace", title: "Green Stone Chip Necklace", shows: "Necklace of small beads with green, uneven stone-style chips along the front.", suggestedCents: 2_299n },
  { item: "disc-link-bracelet", title: "Disc Link Bracelet", shows: "Gold-colored open discs joined by brown cord.", suggestedCents: 1_999n },
  { item: "charm-bracelet", title: "Gold-Tone Charm Bracelet", shows: "Gold-colored chain bracelet with assorted charms.", suggestedCents: 2_499n },
  { item: "textured-bangle-pair", title: "Textured Gold-Tone Bangles, Pair", shows: "Two gold-colored bangles with a twisted, beaded texture.", suggestedCents: 2_799n },
  { item: "turquoise-color-bangle-set", title: "Turquoise-Color Beaded Bangle Set", shows: "Stack of silver-colored bangles set with turquoise-colored beads.", suggestedCents: 2_199n },
  { item: "silk-thread-bangle-set-blue", title: "Silk Thread Bangle Set, Blue", shows: "Blue thread-wrapped bangles with gold-colored trim and two slim stone-set bangles.", suggestedCents: 1_599n },
  { item: "silk-thread-bangle-set-purple", title: "Silk Thread Bangle Set, Purple", shows: "Purple thread-wrapped bangles with small mirror details and two slim stone-set bangles.", suggestedCents: 1_599n },
  { item: "bead-drop-earrings", title: "Bead Drop Earrings, Two Pairs", shows: "Two pairs of hook earrings with pink, purple and blue beads.", suggestedCents: 1_299n },
  { item: "green-stone-cufflinks", title: "Green Stone Cufflinks", shows: "Pair of square cufflinks with smooth, dark green stones.", suggestedCents: 2_499n },
  { item: "red-stone-cufflinks", title: "Red Stone Cufflinks", shows: "Pair of silver-colored rectangular cufflinks edged with small dark red stones.", suggestedCents: 2_799n },
];

export const jewellerySku = (item: string): string => `JWL-${item}`;

export const jewelleryDrafts = (): DraftItem[] => JEWELLERY.map((j) => ({
  sku: jewellerySku(j.item), slug: `${j.item}-jwl`, title: j.title, description: j.shows, categorySlug: "watches-jewellery", priceMinor: j.suggestedCents, photo: j.item,
}));
