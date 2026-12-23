import { describe, expect, it } from "vitest";
import type { CategoryNode } from "@lazaada/shared";
import { shoppable } from "./CategoriesPage";

const node = (slug: string, productCount: number, children: CategoryNode[] = []): CategoryNode => ({ id: slug, name: slug, slug, iconUrl: null, productCount, children });

describe("shoppable", () => {
  it("drops empty categories and empty sections, and keeps the shop's order", () => {
    const out = shoppable([node("kitchen", 4), node("shoes", 0), node("gaming", 3, [node("consoles", 3), node("pads", 0)]), node("beauty", 1)]);
    expect(out.map((c) => c.slug)).toEqual(["kitchen", "gaming", "beauty"]);
    expect(out[1]!.children.map((c) => c.slug)).toEqual(["consoles"]);
  });
});
