/** US delivery addresses: state (2-letter code) and ZIP code. */
export const US_STATES = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"],
  ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"],
  ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"], ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"],
  ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"],
  ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"],
  ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"],
  ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"],
  ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
  ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
] as const satisfies readonly (readonly [string, string])[];

export type UsStateCode = (typeof US_STATES)[number][0];

const BY_CODE = new Map<string, string>(US_STATES.map(([c, n]) => [c, n]));
const BY_NAME = new Map<string, string>(US_STATES.map(([c, n]) => [n.toLowerCase(), c]));

/** "tx", "TX" or "Texas" -> "TX"; anything else -> null. */
export function normalizeState(input: string): string | null {
  const t = input.trim();
  const upper = t.toUpperCase();
  if (BY_CODE.has(upper)) return upper;
  return BY_NAME.get(t.toLowerCase().replace(/\s+/g, " ")) ?? null;
}

export const stateName = (code: string): string => BY_CODE.get(code.toUpperCase()) ?? code;

/** A ZIP code is 5 digits, or ZIP+4 (12345-6789). Returns it tidied, or null. */
export function normalizeZip(input: string): string | null {
  const t = input.trim();
  if (/^\d{5}$/.test(t)) return t;
  const m = /^(\d{5})[-\s]?(\d{4})$/.exec(t);
  return m ? `${m[1]}-${m[2]}` : null;
}

export interface AddressLike {
  line1: string;
  line2?: string | null | undefined;
  city: string;
  region: string;
  postalCode?: string | null | undefined;
}

/** "12 Main St, Apt 4, Austin, TX 78701". Older saved addresses without a ZIP print without one. */
export function formatAddress(a: AddressLike): string {
  const stateZip = [a.region, a.postalCode].filter(Boolean).join(" ");
  return [a.line1, a.line2, a.city, stateZip].filter((p) => p && String(p).trim() !== "").join(", ");
}
