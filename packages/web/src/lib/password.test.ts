import { describe, expect, it } from "vitest";
import { PASSWORD_MIN_LENGTH, passwordProblem, passwordStrength } from "./password";

describe("password policy", () => {
  it("rejects short passwords", () => {
    expect(passwordProblem("Ab1!")).toBe(`Use at least ${PASSWORD_MIN_LENGTH} characters.`);
    expect(passwordStrength("Ab1!").label).toBe("Too short");
  });

  it("requires mixed case and a number", () => {
    expect(passwordProblem("alllowercase1!")).toMatch(/upper and lower/);
    expect(passwordProblem("ALLUPPERCASE1!")).toMatch(/upper and lower/);
    expect(passwordProblem("NoNumbersHere!")).toMatch(/number/);
  });

  it("rejects common passwords", () => {
    expect(passwordProblem("Password123")).toMatch(/too common/);
  });

  it("accepts a strong password and scores it", () => {
    expect(passwordProblem("Lazaada-Shop-2026", "Lazaada-Shop-2026")).toBeNull();
    expect(passwordStrength("Lazaada-Shop-2026").score).toBeGreaterThanOrEqual(3);
  });

  it("detects a confirmation mismatch", () => {
    expect(passwordProblem("Lazaada-Shop-2026", "Lazaada-Shop-2027")).toBe("Passwords do not match.");
  });
});
