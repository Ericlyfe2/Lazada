import { expect, test } from "@playwright/test";

test("an API outage shows an error, never made-up products", async ({ page }) => {
  await page.route(/\/api\/v1\/(home|products)/, (route) => route.fulfill({ status: 500, json: { error: { code: "DOWN", message: "down" } } }));
  await page.goto("/");
  await expect(page.getByText("Couldn't load the home page.")).toBeVisible();
  await expect(page.locator('a[href^="/p/"]')).toHaveCount(0);
});
