import { describe, expect, it } from "vitest";
import { scrubUrl } from "./analytics";

describe("what analytics may see of an address", () => {
  it("drops query strings and fragments, where codes and payment references live", () => {
    expect(scrubUrl("https://shop.example/reset-password?token=secret123#x")).toBe("https://shop.example/reset-password");
    expect(scrubUrl("https://shop.example/pay/return?attempt=1c9c0aa0-8186-4eb6-9685-cfdd491d9ae3&reference=PAY-1")).toBe("https://shop.example/pay/return");
    expect(scrubUrl("https://shop.example/auth/callback?code=abc")).toBe("https://shop.example/auth/callback");
  });
  it("hides whose order, invoice or shop it was, and keeps product names", () => {
    expect(scrubUrl("https://shop.example/orders/1C9C0AA0-8186-4eb6-9685-cfdd491d9ae3/receipt")).toBe("https://shop.example/orders/:id/receipt");
    expect(scrubUrl("https://shop.example/admin/invoices/e0b6fbb5-1e9e-43d0-9a98-e63533df0a25")).toBe("https://shop.example/admin/invoices/:id");
    expect(scrubUrl("https://shop.example/p/slim-resistance-bands-933")).toBe("https://shop.example/p/slim-resistance-bands-933");
    expect(scrubUrl("https://shop.example/")).toBe("https://shop.example/");
  });
});
