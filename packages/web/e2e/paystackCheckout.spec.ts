import { execSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { uniquePhone } from "./phone";

/**
 * Paystack in a real browser, for a Ghanaian account: the shopper sees dollars, is told the cedi amount before paying, and
 * pays that on the page. Paystack is replaced by scripts/fake-paystack.mjs; everything on the shop's side is the real code.
 */
const PAGE = /localhost:9995\/page\//;
const PASSWORD = "Passw0rd!23";

test("Paystack: told the cedi amount, pays exactly that, gets a confirmed dollar order and an invoice", async ({ page }) => {
  const email = `e2e-paystack-${Date.now()}@lazaada.test`;
  await page.goto("/search");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/checkout/);
  // a rate of our own, so the test does not depend on how old the stored one is
  execSync(`pnpm --workspace-root make-admin ${email}`, { stdio: "ignore" });
  const token = await page.evaluate(async () => {
    const res = await fetch("http://localhost:9998/neondb/auth/token", { credentials: "include" });
    return ((await res.json()) as { token: string }).token;
  });
  const set = await page.request.post("http://localhost:4000/api/v1/admin/fx-rates", { headers: { Authorization: `Bearer ${token}` }, data: { quote: "GHS", rate: "12.5" } });
  expect(set.ok()).toBe(true);
  await page.reload();

  await page.getByLabel("Full name").fill("Ama Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Street address").fill("1 Congress Ave");
  await page.getByLabel("City").fill("Austin");
  await page.getByLabel("State").selectOption("TX");
  await page.getByLabel("ZIP code").fill("78701");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue to payment" }).click();
  const radio = page.getByRole("radio", { name: /^Paystack/ });
  await page.locator("label").filter({ has: radio }).click();
  await expect(radio).toBeChecked();

  const dollars = Number(/(\d+\.\d\d)/.exec(await page.getByTestId("checkout-total").innerText())?.[1]);
  const cedis = (Math.round(dollars * 100 * 12.5) / 100).toFixed(2);
  await expect(page.getByTestId("paystack-note")).toContainText(cedis);
  await expect(page.getByTestId("settlement-line")).toContainText(cedis);
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByTestId("exact-amount-note")).toContainText(cedis);
  await page.getByRole("button", { name: /^Pay \$/ }).click();

  await page.waitForURL(PAGE);
  await expect(page.locator("#amount")).toHaveText(`Pay GHS ${cedis}`);

  // leave without paying, come back to the same page, pay
  await page.locator("#back").click();
  await expect(page.getByRole("heading", { name: "You have not paid yet" })).toBeVisible();
  await expect(page.getByText(`Charged as GHS ${cedis}`)).toBeVisible();
  await page.getByTestId("continue-to-pay").click();
  await page.waitForURL(PAGE);
  await page.locator("#pay").click();
  await page.waitForURL(/\/pay\/return\?attempt=/);
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-status", "SUCCEEDED", { timeout: 20_000 });

  await page.goto("/admin/invoices");
  await page.getByLabel("Search invoices").fill(email);
  // this shopper's own row: until the search answers, the list still shows everybody's
  await page.getByRole("row").filter({ hasText: email }).getByRole("link", { name: /Open invoice INV-/ }).click();
  await expect(page.getByTestId("invoice-total")).toHaveText(`$${dollars.toFixed(2)}`);
  await expect(page.getByTestId("invoice-charge")).toHaveText(`Charged GHS ${cedis} at 12.5 per $1`);
});
