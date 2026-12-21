import { describe, expect, it } from "vitest";
import { DEFAULT_SUPPORT_SETTINGS, SUPPORT_PHONE_E164, SUPPORT_TEL_URL, SUPPORT_WHATSAPP_URL, withinHours } from "./support.js";

describe("support contact and hours", () => {
  it("builds every link from the one number", () => {
    expect(SUPPORT_PHONE_E164).toBe("+15715041126");
    expect(SUPPORT_TEL_URL).toBe("tel:+15715041126");
    expect(SUPPORT_WHATSAPP_URL).toBe("https://wa.me/15715041126");
  });

  it("reads business hours in the configured time zone, not the server's", () => {
    // Tuesday 2026-12-15 14:00 UTC is 09:00 in New York: open. 13:59 UTC is 08:59: closed.
    expect(withinHours(DEFAULT_SUPPORT_SETTINGS, new Date("2026-12-15T14:00:00Z"))).toBe(true);
    expect(withinHours(DEFAULT_SUPPORT_SETTINGS, new Date("2026-12-15T13:59:00Z"))).toBe(false);
    expect(withinHours(DEFAULT_SUPPORT_SETTINGS, new Date("2026-12-13T16:00:00Z"))).toBe(false); // Sunday
    expect(withinHours({ ...DEFAULT_SUPPORT_SETTINGS, holidays: ["2026-12-15"] }, new Date("2026-12-15T16:00:00Z"))).toBe(false);
    expect(withinHours({ ...DEFAULT_SUPPORT_SETTINGS, enabled: false }, new Date("2026-12-15T16:00:00Z"))).toBe(false);
  });
});
