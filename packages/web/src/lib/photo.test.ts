import { describe, expect, it } from "vitest";
import { photoProblem } from "./photo";

describe("photoProblem", () => {
  it("takes the three kinds of picture the search reads", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) expect(photoProblem({ type, size: 5_000_000 })).toBeNull();
  });
  it("says what is wrong with anything else", () => {
    for (const type of ["image/gif", "image/svg+xml", "image/heic", "application/pdf", ""]) expect(photoProblem({ type, size: 10 })).toBe("Use a JPG, PNG or WebP picture.");
    expect(photoProblem({ type: "image/png", size: 0 })).toMatch(/empty/);
    expect(photoProblem({ type: "image/png", size: 21 * 1024 * 1024 })).toMatch(/over 20 MB/);
  });
});
