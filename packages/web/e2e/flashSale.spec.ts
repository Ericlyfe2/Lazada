import { expect, test, type Page } from "@playwright/test";

/** The Flash Sale in a real browser: different products on every reload. */
const shown = async (page: Page): Promise<string[]> => {
  const items = page.getByTestId("flash-item");
  await expect(items).toHaveCount(3);
  return Promise.all((await items.all()).map(async (i) => (await i.getAttribute("href")) ?? ""));
};

test("every reload shows products this visitor has not seen", async ({ page }) => {
  await page.goto("/");
  const seen = await shown(page);
  for (let i = 0; i < 4; i += 1) {
    await page.reload();
    await expect.poll(async () => (await shown(page)).some((h) => seen.includes(h))).toBe(false);
    seen.push(...(await shown(page)));
  }
  expect(new Set(seen).size).toBe(15);
});
