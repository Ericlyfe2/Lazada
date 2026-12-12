import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

/**
 * Card and crypto payments in a real browser. Stripe is replaced by scripts/fake-stripe.mjs, which serves a small
 * "Stripe page", answers the Checkout Session calls and delivers a signed webhook when the page is paid, as Stripe does.
 * Everything on the shop's side (checkout screens, redirect, return page, webhook, ledger, receipt) is the real code.
 */
const STRIPE_PAGE = /localhost:9997\/c\/pay\//;

/** Registers a shopper, fills the cart and walks the checkout up to the payment step. */
async function toPaymentStep(page: Page): Promise<void> {
  const email = `e2e-stripe-${Date.now()}-${Math.floor(Math.random() * 1e6)}@lazaada.test`;
  await page.goto("/");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(email);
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
}

test("card checkout: pay on Stripe's page, come back to a confirmed order and a receipt", async ({ page }) => {
  await toPaymentStep(page);

  // Card is offered (and is the default online choice); wallets from Ghana are not.
  await expect(page.getByRole("radio", { name: /Credit or debit card/ })).toBeEnabled();
  await expect(page.getByRole("radio", { name: /MTN Mobile Money/ })).toHaveCount(0);
  await page.getByRole("radio", { name: /Credit or debit card/ }).check({ force: true });
  await expect(page.getByText(/never sees or stores your card number/i)).toBeVisible();
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByTestId("confirm-summary")).toContainText("Ama Mensah");

  await page.getByRole("button", { name: /^Pay \$/ }).click();

  // Sent to the payment page, for the order total, offering a card and nothing else.
  await page.waitForURL(STRIPE_PAGE);
  await expect(page.locator("#fake-stripe")).toBeVisible();
  await expect(page.locator("#amount")).toContainText(/Pay \$\d+\.\d\d USD/);
  await expect(page.locator("#methods")).toHaveText("Methods: card");

  await page.locator("#pay").click();

  // Back on the shop: Stripe's webhook has settled the order.
  await page.waitForURL(/\/pay\/return\?attempt=/);
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-status", "SUCCEEDED", { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible();

  await page.getByRole("link", { name: "View receipt" }).click();
  await expect(page.getByTestId("receipt-payment")).toContainText(/Stripe/);
  await page.goto("/orders");
  await page.getByRole("list").getByRole("button").first().click();
  await expect(page.getByRole("dialog").getByText(/Card or crypto \(Stripe\) · paid/)).toBeVisible();
});

test("crypto checkout asks Stripe for the stablecoin page only", async ({ page }) => {
  await toPaymentStep(page);
  await expect(page.getByRole("radio", { name: /Crypto \(USDC stablecoin\)/ })).toBeEnabled();
  await page.getByRole("radio", { name: /Crypto \(USDC stablecoin\)/ }).check({ force: true });
  await expect(page.getByText(/Only stablecoins are accepted/)).toBeVisible();
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page.getByRole("button", { name: /^Pay \$/ }).click();

  await page.waitForURL(STRIPE_PAGE);
  await expect(page.locator("#methods")).toHaveText("Methods: crypto");
  await page.locator("#pay").click();
  await page.waitForURL(/\/pay\/return\?attempt=/);
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-status", "SUCCEEDED", { timeout: 20_000 });
});

test("backing out of Stripe's page keeps the order, and the shopper can resume, cancel, or try again", async ({ page }) => {
  await toPaymentStep(page);
  await page.getByRole("radio", { name: /Credit or debit card/ }).check({ force: true });
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page.getByRole("button", { name: /^Pay \$/ }).click();
  await page.waitForURL(STRIPE_PAGE);
  const firstPage = page.url();

  // "Back to the shop" without paying
  await page.locator("#back").click();
  await page.waitForURL(/\/pay\/return\?attempt=.*cancelled=1/);
  await expect(page.getByRole("heading", { name: "You have not paid yet" })).toBeVisible();

  // resume: the very same payment page comes back, not a second one
  await page.getByTestId("continue-to-stripe").click();
  await page.waitForURL(STRIPE_PAGE);
  expect(page.url()).toBe(firstPage);

  // leave again and cancel it for good
  await page.locator("#back").click();
  await page.getByRole("button", { name: "Cancel payment" }).click();
  await expect(page.getByRole("heading", { name: "Payment cancelled" })).toBeVisible();

  // the cancelled page is closed at Stripe
  await page.goto(firstPage);
  await expect(page.getByText("This page has expired")).toBeVisible();

  // try again: a new page for the same order
  await page.goBack();
  await page.getByRole("button", { name: "Try paying again" }).click();
  await page.waitForURL(STRIPE_PAGE);
  expect(page.url()).not.toBe(firstPage);
  await page.locator("#pay").click();
  await page.waitForURL(/\/pay\/return\?attempt=/);
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-status", "SUCCEEDED", { timeout: 20_000 });
});

test("an unpaid card order can be paid later from My orders", async ({ page }) => {
  await toPaymentStep(page);
  await page.getByRole("radio", { name: /Credit or debit card/ }).check({ force: true });
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page.getByRole("button", { name: /^Pay \$/ }).click();
  await page.waitForURL(STRIPE_PAGE);

  await page.goto("/orders");
  await page.getByRole("list").getByRole("button").first().click();
  await expect(page.getByText(/awaiting payment/).first()).toBeVisible();
  await page.getByTestId("pay-now").first().click();
  await expect(page.getByRole("heading", { name: "You have not paid yet" })).toBeVisible();
  await page.getByTestId("continue-to-stripe").click();
  await page.waitForURL(STRIPE_PAGE);
  await page.locator("#pay").click();
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-status", "SUCCEEDED", { timeout: 20_000 });
});
