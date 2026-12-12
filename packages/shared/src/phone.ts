/**
 * Mobile numbers, the American way. A plain US number is ten digits (area code, exchange, line), typed as
 * (555) 234-5678, 555-234-5678, 5552345678 or 1-555-234-5678. Every number is stored one way, "+15552345678", so all of
 * those are the same account. A number from another country starts with "+" and its country code (8 to 15 digits in
 * all), so accounts made before the switch to US numbers (+233...) keep working. Spaces, dashes, dots and brackets are
 * ignored. A leading 0 is not a US number and is refused with a hint.
 */
export type PhoneResult = { ok: true; key: string } | { ok: false; message: string };

/** North American numbers: area code and exchange both start with 2-9 (a 0 or 1 is never valid there). */
const NANP = /^[2-9][0-9]{2}[2-9][0-9]{6}$/;
const US_HINT = "Enter a 10-digit US phone number, for example (555) 234-5678.";

export function normalizePhone(input: string): PhoneResult {
  const s = input.trim().replace(/[\s().-]/g, "");
  if (s === "") return { ok: false, message: "Enter your mobile number." };
  if (!/^\+?[0-9]+$/.test(s)) return { ok: false, message: US_HINT };
  if (s.startsWith("+")) {
    if (!/^\+[1-9][0-9]{7,14}$/.test(s)) return { ok: false, message: "After the + enter the country code and number, 8 to 15 digits in all." };
    if (s.startsWith("+1")) return NANP.test(s.slice(2)) ? { ok: true, key: s } : { ok: false, message: US_HINT };
    return { ok: true, key: s };
  }
  if (s.length === 10 && NANP.test(s)) return { ok: true, key: `+1${s}` };
  if (s.length === 11 && s.startsWith("1") && NANP.test(s.slice(1))) return { ok: true, key: `+${s}` };
  return { ok: false, message: US_HINT };
}

/** "+15552345678" -> "(555) 234-5678". Numbers from other countries are returned as stored. */
export function formatPhone(key: string): string {
  const m = /^\+1([2-9][0-9]{2})([2-9][0-9]{2})([0-9]{4})$/.exec(key);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : key;
}

/** Shows only the last two digits, for screens that must not reveal a whole number. */
export function maskPhone(key: string): string {
  const us = /^\+1[2-9][0-9]{2}[2-9][0-9]{2}([0-9]{4})$/.exec(key);
  if (us) return `(•••) •••-••${us[1]?.slice(-2)}`;
  const gh = /^\+?233([0-9]{2})([0-9]{3})([0-9]{4})$/.exec(key);
  if (gh) return `0${gh[1]} ••• ${gh[3]?.slice(-2)}`;
  const digits = key.replace(/\D/g, "");
  return digits.length > 4 ? `••••${digits.slice(-2)}` : "•••";
}

/** Accounts made with a phone number only have no real email; this stand-in is never shown and never mailed. */
export const PLACEHOLDER_EMAIL_DOMAIN = "phone.lazaada.invalid";
export const placeholderEmail = (phoneKey: string): string => `${phoneKey.replace(/\D/g, "")}@${PLACEHOLDER_EMAIL_DOMAIN}`;
export const isPlaceholderEmail = (email: string): boolean => email.toLowerCase().endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);

/** What the sign-in box was given: an email address (it has an @) or a mobile number. */
export const looksLikeEmail = (identifier: string): boolean => identifier.includes("@");
