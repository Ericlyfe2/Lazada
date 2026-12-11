/**
 * Mobile numbers. A number starts with "+" (international, 8 to 15 digits after it) or with "0" (a Ghana number:
 * ten digits in all). Spaces, dashes, dots and brackets are ignored. Every number is stored one way, "+233…", so
 * 0241234567 and +233 24 123 4567 are the same account.
 */
export type PhoneResult = { ok: true; key: string } | { ok: false; message: string };

export function normalizePhone(input: string): PhoneResult {
  const s = input.trim().replace(/[\s().-]/g, "");
  if (s === "") return { ok: false, message: "Enter your mobile number." };
  if (s.startsWith("+")) {
    return /^\+[1-9][0-9]{7,14}$/.test(s) ? { ok: true, key: s } : { ok: false, message: "After the + enter the country code and number, 8 to 15 digits in all." };
  }
  if (s.startsWith("0")) {
    return /^0[0-9]{9}$/.test(s) ? { ok: true, key: `+233${s.slice(1)}` } : { ok: false, message: "A number starting with 0 has 10 digits, for example 0241234567." };
  }
  return { ok: false, message: "Start your number with + or 0." };
}

/** Accounts made with a phone number only have no real email; this stand-in is never shown and never mailed. */
export const PLACEHOLDER_EMAIL_DOMAIN = "phone.lazaada.invalid";
export const placeholderEmail = (phoneKey: string): string => `${phoneKey.replace(/\D/g, "")}@${PLACEHOLDER_EMAIL_DOMAIN}`;
export const isPlaceholderEmail = (email: string): boolean => email.toLowerCase().endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);

/** What the sign-in box was given: an email address (it has an @) or a mobile number. */
export const looksLikeEmail = (identifier: string): boolean => identifier.includes("@");
