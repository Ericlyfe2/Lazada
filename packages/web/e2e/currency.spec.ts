import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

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

const firstPrice = (page: Page) => page.getByTestId("feed").getByTestId("product-card").first().getByTestId("price");
const currencyButton = (page: Page, code: string) => page.getByRole("group", { name: "Currency" }).first().getByRole("button", { name: code });

test("a new visitor sees US dollars until they switch, and the switch survives a reload", async ({ page }) => {
  const asked = new Set<string>();
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) asked.add(req.headers()["x-currency"] ?? "(none)");
  });

  await page.goto("/");
  await expect(firstPrice(page)).toContainText("$");
  await expect(currencyButton(page, "USD")).toHaveAttribute("aria-pressed", "true");
  // includes the early fetch in index.html, which runs before the app does
  expect([...asked]).toEqual(["USD"]);

  await currencyButton(page, "GHS").click();
  await expect(firstPrice(page)).toContainText("GH₵");
  await page.reload();
  await expect(firstPrice(page)).toContainText("GH₵");
});

test("signing up keeps the currency the shopper switched to", async ({ page }) => {
  await page.goto("/register?currency=GBP");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`e2e-cur-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).not.toHaveURL(/\/register/);

  await page.goto("/");
  await expect(currencyButton(page, "GBP")).toHaveAttribute("aria-pressed", "true");
  await expect(firstPrice(page)).toContainText("£");
});
