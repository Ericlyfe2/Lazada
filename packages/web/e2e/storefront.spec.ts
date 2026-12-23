import { expect, test, devices, type Page } from "@playwright/test";

// the storefront, search filters and product page against real data, on a desktop and a phone
const sizes = { desktop: devices["Desktop Chrome"], phone: devices["Pixel 7"] };

/** Collects page errors, console errors and failed API calls. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) problems.push(m.text()); });
  page.on("response", (r) => { if (r.url().includes("/api/v1/") && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  return problems;
}

for (const [name, device] of Object.entries(sizes)) {
  test.describe(name, () => {
    test.use({ viewport: device.viewport, userAgent: device.userAgent, hasTouch: device.hasTouch, isMobile: device.isMobile });

    test("collections lead to filtered lists and products", async ({ page }) => {
      const problems = watch(page);
      await page.goto("/");
      const cards = page.getByTestId("discovery-card");
      await expect(cards.first()).toBeVisible();
      expect(await cards.first().locator("img").count()).toBeGreaterThanOrEqual(2);
      await cards.first().locator("li a").first().click();
      await expect(page).toHaveURL(/\/(search\?|c\/)/);
      await expect(page.locator('a[href^="/p/"]').first()).toBeVisible();
      // the page never scrolls sideways
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(problems).toEqual([]);
    });

    test("the Categories tab lists only categories with something to buy, and each opens its own list", async ({ page }) => {
      const problems = watch(page);
      await page.goto("/");
      await page.getByRole("link", { name: "Categories", exact: true }).filter({ visible: true }).first().click();
      await expect(page).toHaveURL(/\/categories$/);
      const list = page.getByRole("list", { name: "Categories" });
      await expect(list.getByRole("listitem").first()).toBeVisible();
      // each tile says how many items it holds, never zero
      const counts = await list.locator(":scope > li").evaluateAll((lis) => lis.map((li) => li.textContent ?? ""));
      expect(counts.length).toBeGreaterThan(0);
      for (const text of counts) expect(text).toMatch(/[1-9][\d,]* items?$/);
      await list.getByRole("link", { name: /Kitchen & Dining/ }).click();
      await expect(page).toHaveURL(/\/c\/kitchen$/);
      await expect(page.locator('a[href^="/p/"]').first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      // the old Messages address goes to customer support
      await page.goto("/messages");
      await expect(page).toHaveURL(/\/support$/);
      expect(problems).toEqual([]);
    });

    test("a product page, its quantity and shelves, and a missing one", async ({ page }) => {
      const problems = watch(page);
      await page.goto("/search?inStock=true&sort=newest");
      await page.locator('a[href^="/p/"]').first().click();
      await expect(page).toHaveURL(/\/p\//);
      await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
      await expect(page.getByTestId("shelf-item").first()).toBeVisible();
      await page.reload(); // a deep link works on its own
      await expect(page.getByRole("button", { name: "Share" })).toBeVisible();
      expect(problems).toEqual([]);

      await page.goto("/p/there-is-no-such-product");
      await expect(page.getByText("We couldn't find that page.")).toBeVisible();
    });
  });
}

test("a picture that cannot load shows a 'No photo' square", async ({ page }) => {
  await page.route(/\.(webp|jpe?g|png)(\?.*)?$/i, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByTestId("discovery-card").first().locator("img").first()).toHaveAttribute("src", /^data:image\/svg/);
});
