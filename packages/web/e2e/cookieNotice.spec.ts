import { expect, test } from "@playwright/test";

// A first visit: nothing remembered yet.
test.use({ storageState: { cookies: [], origins: [] } });

test("the cookie notice shows once, links to the policy, and stays closed after 'Got it'", async ({ page }) => {
  await page.goto("/");
  const notice = page.getByRole("region", { name: "Cookie notice" });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link", { name: "Cookie Policy" })).toHaveAttribute("href", "/cookies");
  await notice.getByRole("button", { name: "Got it" }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await page.goto("/search");
  await expect(page.getByTestId("feed").getByTestId("product-card").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Cookie notice" })).toHaveCount(0);
});
