import { expect, test } from "@playwright/test";
import { uniquePhone } from "./phone";

test("guest adds to cart, registers, and checks out in US dollars with a US address", async ({ page }) => {
  const email = `e2e-${Date.now()}@lazaada.test`;
  await page.goto("/search");

  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await expect(page).toHaveURL(/\/p\//);
  await expect(page.getByTestId("price").first()).toContainText("$");
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();

  await page.goto("/cart");
  await expect(page.getByTestId("cart-subtotal")).toContainText("$");

  await page.getByRole("link", { name: "Checkout" }).click();
  await expect(page).toHaveURL(/\/login\?next=\/checkout/);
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
  // Step 1: your details (name and phone are typed once; the email comes from the account)
  await expect(page.getByRole("heading", { name: "Your details" })).toBeVisible();
  await page.getByLabel("Full name").fill("Ama Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // Step 2: delivery. The recipient fields start from the contact details.
  await expect(page.getByLabel("Recipient name")).toHaveValue("Ama Mensah");
  await page.getByLabel("Street address").fill("1 Congress Ave");
  await page.getByLabel("Apartment, suite, unit (optional)").fill("Suite 200");
  await page.getByLabel("City").fill("Austin");
  await page.getByLabel("State").selectOption("TX");
  await page.getByLabel("ZIP code").fill("78701");
  // prices open in US dollars, and the guest cart merged into the new account
  const switcher = page.getByRole("group", { name: "Currency" });
  await expect(switcher.getByRole("button", { name: "USD" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settlement-line")).toContainText("You will be charged in US dollars.");
  await expect(page.getByTestId("checkout-total")).toContainText("$");
  const dollars = (await page.getByTestId("checkout-total").textContent())!;
  // looking at it in cedis keeps what was typed, says what will be charged, and switching back gives the same total
  await switcher.getByRole("button", { name: "GHS" }).click();
  await expect(page.getByTestId("checkout-total")).toContainText("GH");
  await expect(page.getByTestId("settlement-line")).toContainText(`Charged as ${dollars}`);
  await expect(page.getByLabel("Street address")).toHaveValue("1 Congress Ave");
  await switcher.getByRole("button", { name: "USD" }).click();
  await expect(page.getByTestId("checkout-total")).toHaveText(dollars);
  // a bad ZIP code keeps the step from continuing
  await page.getByLabel("ZIP code").fill("1234");
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
  await page.getByLabel("ZIP code").fill("78701");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // Step 3: review shows image slot, name, quantity, unit price, shop and totals
  await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
  await expect(page.getByText(/^Sold by /).first()).toBeVisible();
  await expect(page.getByTestId("checkout-total")).toContainText("$");
  await page.getByRole("button", { name: "Continue to payment" }).click();

  // Ghana wallets are not offered to US shoppers at all; Flashcoin is visible but disabled until verified.
  await expect(page.getByRole("radio", { name: /MTN Mobile Money/ })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Telecel Cash/ })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Flashcoin/ })).toBeDisabled();
  await expect(page.getByText(/Flashcoin.*disabled|disabled.*Flashcoin|verification gate/i).first()).toBeVisible();

  // Pay on delivery stays available, so the order can still be placed without a provider.
  await page.locator("label").filter({ has: page.getByRole("radio", { name: /Pay on delivery/ }) }).click();
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByTestId("confirm-summary")).toContainText("Ama Mensah");
  await expect(page.getByTestId("exact-amount-note")).toContainText("when your order arrives");
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByTestId("settlement-note")).toContainText("charged in US dollars");
  await expect(page.getByRole("heading", { name: "Order placed!" })).toBeVisible();
});
