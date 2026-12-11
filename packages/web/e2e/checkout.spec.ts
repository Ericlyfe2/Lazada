import { expect, test } from "@playwright/test";
import { uniquePhone } from "./phone";

test("guest adds to cart, registers, and checks out in USD with a visible GHS settlement line", async ({ page }) => {
  const email = `e2e-${Date.now()}@lazaada.test`;
  await page.goto("/?currency=USD");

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
  await page.getByLabel("Phone number").fill("0240000000");
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // Step 2: delivery. The recipient fields start from the contact details.
  await expect(page.getByLabel("Recipient name")).toHaveValue("Ama Mensah");
  await page.getByLabel("Street address").fill("1 Ring Road");
  await page.getByLabel("City").fill("Accra");
  await page.getByLabel("Region").fill("Greater Accra");
  // the new account stays in the dollars the guest was browsing in; cedis are one click away
  await expect(page.getByTestId("checkout-total")).toContainText("$");
  await page.getByRole("group", { name: "Currency" }).getByRole("button", { name: "GHS" }).click();
  await expect(page.getByTestId("settlement-line")).toContainText("You will be charged in GH₵.");
  await page.getByRole("group", { name: "Currency" }).getByRole("button", { name: "USD" }).click();
  // the guest cart must have merged into the new account's cart
  await expect(page.getByTestId("settlement-line")).toContainText(/Charged as GH₵[\d,]+\.\d{2} at today's rate\./);
  await expect(page.getByTestId("checkout-total")).toContainText("$");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // Step 3: review shows image slot, name, quantity, unit price, shop and totals
  await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
  await expect(page.getByText(/^Sold by /).first()).toBeVisible();
  await expect(page.getByTestId("checkout-total")).toContainText("$");
  await page.getByRole("button", { name: "Continue to payment" }).click();

  // No live provider credentials in the browser suite: wallet options must be visible but disabled.
  await expect(page.getByRole("radio", { name: /MTN Mobile Money/ })).toBeDisabled();
  await expect(page.getByRole("radio", { name: /Telecel Cash/ })).toBeDisabled();
  await expect(page.getByRole("radio", { name: /Flashcoin/ })).toBeDisabled();
  await expect(page.getByText(/Flashcoin.*disabled|disabled.*Flashcoin|verification gate/i).first()).toBeVisible();

  // Cash on delivery stays available, so the order can still be placed without a provider.
  await page.getByRole("radio", { name: /Cash on delivery/ }).check({ force: true });
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByTestId("confirm-summary")).toContainText("Ama Mensah");
  await expect(page.getByTestId("exact-amount-note")).toContainText("when your order arrives");
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByTestId("settlement-note")).toContainText("Charged as GH₵");
  await expect(page.getByRole("heading", { name: "Order placed!" })).toBeVisible();
});
