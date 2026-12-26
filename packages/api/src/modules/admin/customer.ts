import type { Prisma } from "@prisma/client";
import { isPlaceholderEmail, maskPhone, normalizePhone } from "@lazaada/shared";
import { maskEmail } from "../../lib/csv.js";

/** What `contactOf` and `maskedContact` need of an order's customer. Not everyone has an email address: some sign up by phone. */
export const customerSelect = { email: true, phone: true } satisfies Prisma.UserSelect;

/** For exports, which never carry a full address or number. */
export const maskedContact = (u: { email: string; phone: string | null }): string => (isPlaceholderEmail(u.email) ? maskPhone(u.phone ?? "") : maskEmail(u.email));

/** Finds a customer by a part of the email address, or by a mobile number typed in full, in any of the usual ways. */
export function customerSearch(q: string): Prisma.UserWhereInput {
  const phone = normalizePhone(q);
  return { OR: [{ email: { contains: q, mode: "insensitive" } }, ...(phone.ok ? [{ phoneKey: phone.key }] : [])] };
}
