import { describe, expect, it } from "vitest";
import { isPlaceholderEmail, looksLikeEmail, normalizePhone, placeholderEmail } from "./phone.js";

const key = (v: string) => { const r = normalizePhone(v); return r.ok ? r.key : r.message; };

describe("normalizePhone", () => {
  it("turns a Ghana number starting with 0 into +233", () => {
    expect(key("0241234567")).toBe("+233241234567");
    expect(key(" 024 123-4567 ")).toBe("+233241234567");
    expect(key("(024) 123 4567")).toBe("+233241234567");
  });
  it("keeps a number that starts with +", () => {
    expect(key("+233241234567")).toBe("+233241234567");
    expect(key("+233 24 123 4567")).toBe("+233241234567");
    expect(key("+44 7911 123456")).toBe("+447911123456");
  });
  it("treats 0241234567 and +233241234567 as the same account", () => {
    expect(key("0241234567")).toBe(key("+233241234567"));
  });
  it("refuses a number that starts with neither + nor 0", () => {
    expect(key("241234567")).toBe("Start your number with + or 0.");
    expect(key("233241234567")).toBe("Start your number with + or 0.");
  });
  it("refuses wrong lengths and letters", () => {
    expect(normalizePhone("024123").ok).toBe(false);
    expect(normalizePhone("02412345678").ok).toBe(false);
    expect(normalizePhone("+12").ok).toBe(false);
    expect(normalizePhone("+0241234567").ok).toBe(false);
    expect(normalizePhone("024abc4567").ok).toBe(false);
    expect(normalizePhone("").ok).toBe(false);
  });
});

describe("placeholder emails", () => {
  it("are recognised and never look like a real address", () => {
    const e = placeholderEmail("+233241234567");
    expect(e).toBe("233241234567@phone.lazaada.invalid");
    expect(isPlaceholderEmail(e)).toBe(true);
    expect(isPlaceholderEmail("ama@example.com")).toBe(false);
  });
  it("sign-in tells an email from a number by the @", () => {
    expect(looksLikeEmail("ama@example.com")).toBe(true);
    expect(looksLikeEmail("0241234567")).toBe(false);
  });
});
