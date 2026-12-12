import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

const firstPrice = (page: Page) => page.getByTestId("feed").getByTestId("product-card").first().getByTestId("price");

test("every price is in US dollars and every API request carries X-Currency: USD", async ({ page }) => {
  const missingHeader: string[] = [];
  const seen = new Set<string>();
  page.on("request", (req) => {
    const { pathname } = new URL(req.url());
    if (!pathname.startsWith("/api/")) return;
    const h = req.headers()["x-currency"];
    if (!h) missingHeader.push(`${req.method()} ${pathname}`);
    else seen.add(h);
  });

  await page.goto("/");
  await expect(firstPrice(page)).toContainText("$");
  // there is nothing to switch
  await expect(page.getByRole("group", { name: "Currency" })).toHaveCount(0);
  expect(missingHeader).toEqual([]);
  // includes the early fetch in index.html, which runs before the app does
  expect([...seen]).toEqual(["USD"]);
});

test("an old link or tab that still asks for cedis or pounds is shown dollars", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("currency", "GHS"));
  await page.goto("/?currency=GBP");
  await expect(firstPrice(page)).toContainText("$");
  await expect(firstPrice(page)).not.toContainText("GH₵");
  await expect(firstPrice(page)).not.toContainText("£");
  await page.reload();
  await expect(firstPrice(page)).toContainText("$");
});

test("signing up with a US number keeps prices in dollars", async ({ page }) => {
  await page.goto("/register");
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
  await expect(firstPrice(page)).toContainText("$");
});

test("a Ghana-style number is refused with a US example", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill("0241234567");
  await page.getByLabel("Email").fill(`e2e-bad-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByText(/10-digit US phone number/)).toBeVisible();
  await expect(page).toHaveURL(/\/register/);
});
