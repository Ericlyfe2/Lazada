import { expect, test, type Page } from "@playwright/test";
import { startFakeZazapay, type FakeZazapay } from "../../../scripts/fake-zazapay.mjs";
import { uniquePhone } from "./phone";

/**
 * Crypto through ZazaPay in a real browser: hidden on a small order; on a large one choose a coin and network, get an
 * address, change network, pay in two parts, and see the order paid. ZazaPay is scripts/fake-zazapay.mjs.
 */
let zaza: FakeZazapay;
test.beforeAll(async () => { zaza = await startFakeZazapay(9993); });
test.afterAll(async () => { await zaza.close(); });

async function toPaymentStep(page: Page, search: string): Promise<void> {
  await page.goto(search);
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`e2e-zaza-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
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
  await expect(page.getByRole("radio", { name: /^Pay on delivery/ })).toBeAttached();
}
const crypto = (page: Page) => page.getByRole("radio", { name: /^Crypto \(USDT or USDC\)/ });

test("ZazaPay is left out of an order under 50 dollars", async ({ page }) => {
  await toPaymentStep(page, "/search?maxPrice=2000");
  await expect(crypto(page)).toHaveCount(0);
});

test("ZazaPay: choose a coin, change network, pay in two parts, order is paid", async ({ page }) => {
  await toPaymentStep(page, "/search?minPrice=6000");
  await expect(crypto(page)).not.toBeChecked(); // never chosen for them
  await page.locator("label").filter({ has: crypto(page) }).click();
  await page.getByLabel("Coin and network").selectOption("USDC_BASE");
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByTestId("exact-amount-note")).toContainText("USDC on Base");
  await page.getByRole("button", { name: /^Pay \$/ }).click();

  await expect(page).toHaveURL(/\/pay\/return\?attempt=/);
  await expect(page.getByRole("heading", { name: "Pay with USDC" })).toBeVisible();
  const first = await page.getByTestId("zaza-address").innerText();
  page.on("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Cancel or change network" }).click();
  await expect(page.getByRole("heading", { name: "Payment cancelled" })).toBeVisible();
  await expect(page.getByText(first)).toHaveCount(0);
  await page.getByLabel("Coin and network").selectOption("USDT_TRON");
  await page.getByRole("button", { name: "Try paying again" }).click();
  await expect(page.getByRole("heading", { name: "Pay with USDT" })).toBeVisible();
  const address = await page.getByTestId("zaza-address").innerText();
  expect(address).not.toBe(first);
  await page.screenshot({ path: "test-results/zazapay-address.png", fullPage: true });

  // leave, and come back the way a buyer would after sending from their wallet
  await page.goto("/orders");
  await page.locator("li > button").filter({ hasText: "$" }).first().click();
  await page.getByTestId("zaza-pay").click();
  await expect(page.getByTestId("zaza-address")).toHaveText(address);

  const payment = [...zaza.state.payments.values()].find((p) => p.address === address)!;
  zaza.receive(payment.id, 20);
  await page.getByRole("button", { name: "I have sent it, check now" }).click();
  await expect(page.getByTestId("zaza-part")).toContainText("20.00 USDT has arrived");
  await expect(page.getByTestId("zaza-amount")).toHaveText(`${(payment.price - 20).toFixed(2)} USDT`);
  await expect(page.getByRole("button", { name: "Cancel or change network" })).toHaveCount(0);

  zaza.receive(payment.id, payment.price - 20);
  await zaza.webhook("tenant.payment.confirmed", zaza.lookupView(zaza.find(payment.id)!));
  await page.getByRole("button", { name: "I have sent it, check now" }).click();
  await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible();
});
