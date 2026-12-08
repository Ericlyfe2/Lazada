import { expect, test } from "@playwright/test";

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
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();

  await expect(page).toHaveURL(/\/checkout/);
  // a new account defaults to cedis, whatever the guest was browsing in
  await expect(page.getByTestId("checkout-total")).toContainText("GH₵");
  await expect(page.getByTestId("settlement-line")).toContainText("You will be charged in GH₵.");
  await page.getByRole("group", { name: "Currency" }).getByRole("button", { name: "USD" }).click();
  // the guest cart must have merged into the new account's cart
  await expect(page.getByTestId("settlement-line")).toContainText(/Charged as GH₵[\d,]+\.\d{2} at today's rate\./);
  await expect(page.getByTestId("checkout-total")).toContainText("$");

  for (const [label, value] of [["Full name", "Ama Mensah"], ["Phone number", "0240000000"], ["Street address", "1 Ring Road"], ["City", "Accra"], ["Region", "Greater Accra"]] as const) {
    await page.getByLabel(label).fill(value);
  }
  await page.getByRole("button", { name: "Place Order" }).click();
  await expect(page.getByTestId("settlement-note")).toContainText("Charged as GH₵");
});
