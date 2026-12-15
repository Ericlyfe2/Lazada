import { expect, test } from "@playwright/test";
import { uniquePhone } from "./phone";

/** Typing into checkout and then leaving (back to the cart, the browser's Back button, a reload) must not wipe the form. */
test("what was typed in checkout is still there after leaving and coming back", async ({ page }) => {
  await page.goto("/search");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`e2e-draft-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/checkout/);

  // contact step: change the name, go on, start the address
  await page.getByLabel("Full name").fill("Ama Draft Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Street address", { exact: true }).fill("1 Congress Ave");
  await page.getByLabel("City", { exact: true }).fill("Austin");
  await page.getByLabel("State", { exact: true }).selectOption("TX");

  // stepping back inside checkout keeps the details
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByLabel("Full name")).toHaveValue("Ama Draft Mensah");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("Street address", { exact: true })).toHaveValue("1 Congress Ave");

  // leave checkout altogether and come back: same step, same details
  await page.getByRole("link", { name: "Back to cart" }).click();
  await expect(page).toHaveURL(/\/cart/);
  await page.goBack();
  await expect(page).toHaveURL(/\/checkout/);
  await expect(page.getByLabel("Street address", { exact: true })).toHaveValue("1 Congress Ave");
  await expect(page.getByLabel("City", { exact: true })).toHaveValue("Austin");
  await expect(page.getByLabel("State", { exact: true })).toHaveValue("TX");

  // and a full reload of the page too
  await page.reload();
  await expect(page.getByLabel("Street address", { exact: true })).toHaveValue("1 Congress Ave");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByLabel("Full name")).toHaveValue("Ama Draft Mensah");
});
