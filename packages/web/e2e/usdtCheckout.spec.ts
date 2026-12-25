import { expect, test } from "@playwright/test";
import { markPaid, startFakeTronscan, type FakeTronscan } from "../../../scripts/fake-tronscan.mjs";
import { uniquePhone } from "./phone";

/**
 * USDT in a real browser: choose it, get an exact amount for this order, leave and find the cart still full, check out
 * again onto the same order, come back from My orders, paste the transaction ID, see the order paid and the cart empty. The Tron chain is replaced by scripts/fake-tronscan.mjs.
 */
const PASSWORD = "Passw0rd!23";
const ADDRESS = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";
let tron: FakeTronscan;

test.beforeAll(async () => {
  tron = await startFakeTronscan(9994);
});
test.afterAll(async () => {
  await tron.close();
});

test("USDT: exact amount shown, comes back from My orders, pastes the transaction ID, order is paid", async ({ page }) => {
  await page.goto("/search");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`e2e-usdt-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/checkout/);

  await page.getByLabel("Full name").fill("Ama Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Street address").fill("1 Congress Ave");
  await page.getByLabel("City").fill("Austin");
  await page.getByLabel("State").selectOption("TX");
  await page.getByLabel("ZIP code").fill("78701");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue to payment" }).click();
  const radio = page.getByRole("radio", { name: /^USDT/ });
  await page.locator("label").filter({ has: radio }).click();
  await expect(radio).toBeChecked();
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page.getByRole("button", { name: /^Pay \$/ }).click();

  // the price plus a fraction of a cent that is this order's alone
  await expect(page.getByRole("heading", { name: "Pay with USDT" })).toBeVisible();
  const amount = /(\d+\.\d{4}) USDT/.exec(await page.getByTestId("usdt-amount").innerText())?.[1] ?? "";
  expect(amount).not.toBe("");

  // stop here and go back: the item is still in the cart, and checking out again is the same order for the same amount
  await page.goto("/cart");
  await expect(page.getByTestId("cart-subtotal")).toBeVisible();
  await expect(page.getByText("Service fee", { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/cart-kept.png", fullPage: true });
  await page.goto("/checkout");
  await page.getByLabel("Full name").fill("Ama Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue to payment" }).click();
  await page.locator("label").filter({ has: radio }).click();
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page.getByRole("button", { name: /^Pay \$/ }).click();
  await expect(page.getByTestId("usdt-amount")).toContainText(amount);
  await page.goto("/orders");
  await expect(page.locator("li > button").filter({ hasText: "$" })).toHaveCount(1);

  // leave, and come back the way a buyer would after sending from their wallet
  await page.goto("/orders");
  await page.locator("li > button").filter({ hasText: "$" }).first().click();
  await page.getByTestId("usdt-pay").click();
  await expect(page.getByTestId("usdt-amount")).toContainText(amount);

  const hash = Date.now().toString(16).padStart(64, "a");
  markPaid(tron.state, hash, ADDRESS, BigInt(amount.replace(".", "")) * 100n);
  await page.getByLabel(/paste your transaction ID/).fill(hash);
  await page.getByRole("button", { name: "Confirm payment" }).click();
  await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible({ timeout: 20_000 });
  await page.goto("/cart");
  await expect(page.getByText("Your cart is waiting for something special.")).toBeVisible();
});
