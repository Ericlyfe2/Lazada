import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

const firstPrice = (page: Page) => page.getByTestId("feed").getByTestId("product-card").first().getByTestId("price");

test("prices open in US dollars, can be shown in cedis, and every request says which", async ({ page }) => {
  const missingHeader: string[] = [];
  const seen = new Set<string>();
  page.on("request", (req) => {
    const { pathname } = new URL(req.url());
    if (!pathname.startsWith("/api/")) return;
    const h = req.headers()["x-currency"];
    if (!h) missingHeader.push(`${req.method()} ${pathname}`);
    else seen.add(h);
  });

  await page.goto("/search");
  await expect(firstPrice(page)).toContainText("$");
  const dollars = await firstPrice(page).textContent();
  expect([...seen]).toEqual(["USD"]);

  const switcher = page.getByRole("group", { name: "Currency" });
  await switcher.getByRole("button", { name: "GHS" }).click();
  await expect(firstPrice(page)).toContainText("GH");
  await expect(page.getByRole("note")).toContainText("charged in US dollars");
  await page.reload();
  await expect(firstPrice(page)).toContainText("GH");

  await switcher.getByRole("button", { name: "USD" }).click();
  // converting there and back must land on the very same price
  await expect(firstPrice(page)).toHaveText(dollars!);
  await expect(page.getByRole("note")).toHaveCount(0);
  expect(missingHeader).toEqual([]);
  expect([...seen].sort()).toEqual(["GHS", "USD"]);
});

test("an old link or tab that asks for pounds is shown dollars", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("currency", "GBP"));
  await page.goto("/search?currency=GBP");
  await expect(firstPrice(page)).toContainText("$");
  await expect(firstPrice(page)).not.toContainText("£");
  await page.reload();
  await expect(firstPrice(page)).toContainText("$");
});

test("with only dollars offered by the server, there is no switch and a tab left on cedis shows dollars", async ({ page }) => {
  await page.route("**/api/v1/currencies", (route) =>
    route.fulfill({ json: { base: "USD", currencies: [{ code: "USD", symbol: "$", exponent: 2, rate: "1", rateAsOf: new Date().toISOString() }] } }),
  );
  await page.addInitScript(() => sessionStorage.setItem("currency", "GHS"));
  await page.goto("/search");
  await expect(firstPrice(page)).toContainText("$");
  await expect(firstPrice(page)).not.toContainText("GH");
  await expect(page.getByRole("group", { name: "Currency" })).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("group", { name: "Currency" })).toHaveCount(0);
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

  await page.goto("/search");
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

test("switching to cedis and straight back never leaves cedi prices behind, even when the cedi answer comes late", async ({ page }) => {
  await page.goto("/search");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/cart");
  const subtotal = page.getByTestId("cart-subtotal");
  await expect(subtotal).toContainText("$");
  const dollars = (await subtotal.textContent())!;

  let late = 0;
  await page.route("**/api/v1/cart", async (route) => {
    if (route.request().headers()["x-currency"] !== "GHS") return route.continue();
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue().catch(() => undefined); // the page may have given up on it
    late += 1;
  });
  const switcher = page.getByRole("group", { name: "Currency" });
  await switcher.getByRole("button", { name: "GHS" }).click();
  await switcher.getByRole("button", { name: "USD" }).click();
  await expect.poll(() => late).toBeGreaterThan(0);
  await page.waitForLoadState("networkidle");
  await expect(subtotal).toHaveText(dollars);
});
