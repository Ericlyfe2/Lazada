import type { AddressFields } from "@lazaada/shared";

type Row = { name: string; phone: string; line1: string; line2: string | null; city: string; region: string; postalCode: string | null };

/** The address fields a customer, seller or receipt may see, in one shape everywhere. */
export const addressFields = (a: Row): AddressFields => ({
  name: a.name, phone: a.phone, line1: a.line1, line2: a.line2, city: a.city, region: a.region, postalCode: a.postalCode,
});
