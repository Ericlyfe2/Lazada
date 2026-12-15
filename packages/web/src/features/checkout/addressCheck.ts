import { normalizeState, normalizeZip, phoneSchema } from "@lazaada/shared";

export type Address = { name: string; phone: string; line1: string; line2: string; city: string; region: string; postalCode: string };

export const validPhone = (v: string): boolean => phoneSchema.safeParse(v).success;

/** What is still missing or wrong in a delivery address, in the words the form uses. Empty when it can be used. */
export function addressProblems(a: Address): string[] {
  const out: string[] = [];
  if (a.name.trim().length < 2) out.push("Recipient name");
  if (!validPhone(a.phone)) out.push("A US phone number");
  if (a.line1.trim().length < 3) out.push("Street address");
  if (a.city.trim().length === 0) out.push("City");
  if (normalizeState(a.region) === null) out.push("State");
  if (normalizeZip(a.postalCode) === null) out.push("ZIP code");
  return out;
}

export const addressComplete = (a: Address): boolean => addressProblems(a).length === 0;

/** A saved address as the form holds it. */
export const fromSaved = (a: { name: string; phone: string; line1: string; line2: string | null; city: string; region: string; postalCode: string | null }): Address => ({
  name: a.name, phone: a.phone, line1: a.line1, line2: a.line2 ?? "", city: a.city, region: a.region, postalCode: a.postalCode ?? "",
});
