/**
 * Brand and contact details shown in the footer and on legal pages. These are PLACEHOLDERS — replace them with
 * the real values before launch. Kept in one place so there is a single source of truth; for production the
 * contact address is better served from server config than baked into the client bundle.
 */

export const BRAND = "Lazaada";

/** The tagline under the brand in the footer. */
export const TAGLINE = "A marketplace for shoppers in the United States. All prices in US dollars.";

/** Short brand slogan, typed out under the logo on the loading splash. Keep it short so it types quickly. */
export const SLOGAN = "Find it. Love it. Get it.";

/** TODO: replace with real support contact details. The `.example` address makes the placeholder obvious. */
export const CONTACT = {
  email: "support@lazaada.example",
  /** The one support number lives in @lazaada/shared (SUPPORT_PHONE_DISPLAY); this mirrors it for older imports. */
  phone: "+1 (571) 504-1126",
  /** A short city/country line, or empty to hide it. */
  address: "«City, Country»",
} as const;

/** Social links. Leave an href empty ("") to hide that entry. */
export const SOCIALS: { label: string; href: string }[] = [
  { label: "Instagram", href: "https://instagram.com/" },
  { label: "Facebook", href: "https://facebook.com/" },
  { label: "X", href: "https://x.com/" },
  { label: "TikTok", href: "https://tiktok.com/" },
];
