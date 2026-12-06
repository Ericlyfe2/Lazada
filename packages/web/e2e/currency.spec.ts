import { expect, test } from "@playwright/test";

test("switching GHS -> USD -> GBP re-prices the first product card, and every API request carries X-Currency", async ({ page }) => {
  const missingHeader: string[] = [];
  const seen: Record<string, string[]> = {};
  page.on("request", (req) => {
    const { pathname } = new URL(req.url());
    if (!pathname.startsWith("/api/")) return;
    const h = req.headers()["x-currency"];
    if (!h) missingHeader.push(`${req.method()} ${pathname}`);
    else (seen[h] ??= []).push(pathname);
  });

  await page.goto("/?currency=GHS");
  const price = () => page.getByTestId("feed").getByTestId("product-card").first().getByTestId("price");
  const switcher = page.getByRole("group", { name: "Currency" }).first();

  await expect(price()).toContainText("GH₵");
  const ghs = await price().innerText();

  await switcher.getByRole("button", { name: "USD" }).click();
  await expect(price()).toContainText("$");
  const usd = await price().innerText();

  await switcher.getByRole("button", { name: "GBP" }).click();
  await expect(price()).toContainText("£");
  const gbp = await price().innerText();

  expect(new Set([ghs, usd, gbp]).size).toBe(3);
  expect(missingHeader).toEqual([]);
  expect(Object.keys(seen).sort()).toEqual(["GBP", "GHS", "USD"]);
  expect(await page.evaluate(() => sessionStorage.getItem("currency"))).toBe("GBP");
});
