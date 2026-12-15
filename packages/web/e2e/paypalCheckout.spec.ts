import { execSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

/**
 * PayPal and PayPal crypto in a real browser, then the invoice staff see. PayPal is replaced by scripts/fake-paypal.mjs,
 * which serves a small "PayPal page", answers the Orders calls and calls the shop back, as PayPal does. Everything on the
 * shop's side is the real code.
 */
const PAYPAL_PAGE = /localhost:9996\/checkoutnow/;
const PASSWORD = "Passw0rd!23";

async function register(page: Page, next: string): Promise<string> {
  const email = `e2e-paypal-${Date.now()}-${Math.floor(Math.random() * 1e6)}@lazaada.test`;
  await page.goto(`/register?next=${next}`);
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  return email;
}

/** A new shopper with one item, taken to PayPal's page for the chosen option. Returns their email. */
async function toPayPal(page: Page, option: RegExp): Promise<string> {
  await page.goto("/search");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  const email = await register(page, "/checkout");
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
  await page.getByRole("radio", { name: option }).check({ force: true });
  await expect(page.getByText(/PayPal's secure page/).first()).toBeVisible();
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page.getByRole("button", { name: /^Pay \$/ }).click();
  await page.waitForURL(PAYPAL_PAGE);
  return email;
}

const paid = (page: Page) => expect(page.getByTestId("payment-return")).toHaveAttribute("data-status", "SUCCEEDED", { timeout: 20_000 });

test("PayPal: approve, come back to a confirmed order, and staff can open the invoice", async ({ page, browser }) => {
  const buyer = await toPayPal(page, /^PayPal Pay with/);
  await expect(page.locator("#source")).toHaveText("Source: paypal");
  const amount = /\$(\d+\.\d\d)/.exec(await page.locator("#amount").innerText())?.[1];
  await page.locator("#pay").click();
  await page.waitForURL(/\/pay\/return\?attempt=/);
  await paid(page);
  await page.getByRole("link", { name: "View receipt" }).click();
  await expect(page.getByTestId("receipt-payment")).toContainText(/PayPal/);
  await expect(page.getByTestId("receipt-confirmation")).toContainText(/Confirmed by the payment provider/);

  // the admin side, on a laptop
  const staff = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const admin = await register(staff, "/account");
  await expect(staff).toHaveURL(/\/account/);
  execSync(`pnpm --workspace-root make-admin ${admin}`, { stdio: "ignore" });
  await staff.goto("/admin/invoices");
  await staff.getByLabel("Search invoices").fill(buyer);
  const row = staff.getByRole("row").filter({ hasText: buyer });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Paid");
  await row.getByRole("link", { name: /Open invoice INV-/ }).click();
  const sheet = staff.getByTestId("invoice");
  await expect(sheet.getByTestId("invoice-number")).toHaveText(/^INV-\d{6,}$/);
  await expect(sheet.getByTestId("invoice-total")).toHaveText(`$${amount}`);
  await expect(sheet.getByTestId("invoice-balance")).toHaveText("$0.00");
  await expect(sheet).toContainText("1 Congress Ave, Austin, TX 78701");
  await expect(sheet).toContainText(/Transaction CAP/);

  // on paper there is only the invoice
  await staff.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  await expect(staff.getByRole("button", { name: "Print or save as PDF" })).toBeHidden();
  await expect(staff.getByRole("navigation")).toHaveCount(0);
  await staff.emulateMedia({ media: "screen" });
  await staff.getByRole("button", { name: "Go back" }).click();
  await expect(staff).toHaveURL(/\/admin\/invoices$/);
  await staff.close();
});

test("PayPal crypto: PayPal's crypto page, then a confirmed order", async ({ page }) => {
  await toPayPal(page, /Crypto with PayPal/);
  await expect(page.locator("#source")).toHaveText("Source: crypto");
  await page.locator("#pay").click();
  await page.waitForURL(/\/pay\/return\?attempt=/);
  await paid(page);
});

test("leaving PayPal without paying keeps the order; resume, cancel and start again", async ({ page }) => {
  await toPayPal(page, /^PayPal Pay with/);
  const first = page.url();
  await page.locator("#back").click();
  await expect(page.getByRole("heading", { name: "You have not paid yet" })).toBeVisible();
  await page.getByTestId("continue-to-pay").click();
  await page.waitForURL(PAYPAL_PAGE);
  expect(page.url()).toBe(first);
  await page.locator("#back").click();
  await page.getByRole("button", { name: "Cancel payment" }).click();
  await expect(page.getByRole("heading", { name: "Payment cancelled" })).toBeVisible();
  await page.getByRole("button", { name: "Try paying again" }).click();
  await page.waitForURL(PAYPAL_PAGE);
  expect(page.url()).not.toBe(first);

  // or pay later, from My orders
  await page.goto("/orders");
  await page.getByRole("list").getByRole("button").first().click();
  await page.getByTestId("pay-now").first().click();
  await page.getByTestId("continue-to-pay").click();
  await page.waitForURL(PAYPAL_PAGE);
  await page.locator("#pay").click();
  await paid(page);
});
