import { describe, expect, it } from "vitest";
import { formatPhone, isPlaceholderEmail, looksLikeEmail, maskPhone, normalizePhone, placeholderEmail } from "./phone.js";

const key = (v: string) => { const r = normalizePhone(v); return r.ok ? r.key : r.message; };

describe("normalizePhone (US numbers)", () => {
  it("turns a US number into +1 however it is typed", () => {
    for (const v of ["5552345678", "(555) 234-5678", "555-234-5678", "555.234.5678", " 555 234 5678 ", "1-555-234-5678", "15552345678", "+1 (555) 234-5678", "+15552345678"]) {
      expect(key(v)).toBe("+15552345678");
    }
  });
  it("refuses numbers North America cannot have", () => {
    expect(normalizePhone("1552345678").ok).toBe(false); // area code starts with 1
    expect(normalizePhone("0552345678").ok).toBe(false); // starts with 0
    expect(normalizePhone("5551234567").ok).toBe(false); // exchange starts with 1
    expect(normalizePhone("+10552345678").ok).toBe(false);
    expect(normalizePhone("+15551234567").ok).toBe(false);
  });
  it("refuses wrong lengths, letters and the old Ghana 0 format, with a US hint", () => {
    for (const v of ["555234567", "55523456789", "(555) 234-567", "555abc5678", "", "0241234567"]) {
      expect(normalizePhone(v).ok).toBe(false);
    }
    expect(key("0241234567")).toBe("Enter a 10-digit US phone number, for example (555) 234-5678.");
    expect(key("")).toBe("Enter your mobile number.");
  });
  it("still accepts a number from another country when it starts with + and the country code", () => {
    expect(key("+233241234567")).toBe("+233241234567");
    expect(key("+233 24 123 4567")).toBe("+233241234567");
    expect(key("+44 7911 123456")).toBe("+447911123456");
    expect(normalizePhone("+12").ok).toBe(false);
    expect(normalizePhone("+0241234567").ok).toBe(false);
  });
  it("treats every way of writing one US number as the same account", () => {
    expect(key("(555) 234-5678")).toBe(key("+1 555 234 5678"));
  });
});

describe("formatPhone and maskPhone", () => {
  it("shows a US number the American way and leaves others as stored", () => {
    expect(formatPhone("+15552345678")).toBe("(555) 234-5678");
    expect(formatPhone("+233241234567")).toBe("+233241234567");
  });
  it("hides all but the last two digits", () => {
    expect(maskPhone("+15552345678")).toBe("(•••) •••-••78");
    expect(maskPhone("+233241234567")).toBe("024 ••• 67");
    expect(maskPhone("+447911123456")).toBe("••••56");
    expect(maskPhone("x")).toBe("•••");
  });
});

describe("placeholder emails", () => {
  it("are recognised and never look like a real address", () => {
    const e = placeholderEmail("+15552345678");
    expect(e).toBe("15552345678@phone.lazaada.invalid");
    expect(isPlaceholderEmail(e)).toBe(true);
    expect(isPlaceholderEmail("ama@example.com")).toBe(false);
  });
  it("sign-in tells an email from a number by the @", () => {
    expect(looksLikeEmail("ama@example.com")).toBe(true);
    expect(looksLikeEmail("5552345678")).toBe(false);
  });
});
