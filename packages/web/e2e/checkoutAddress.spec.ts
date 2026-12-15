import { expect, test } from "@playwright/test";
import { uniquePhone } from "./phone";

/**
 * A shopper whose newest saved address is from before the US switch (a Ghana state, a Ghana phone number, no ZIP code).
 * It used to be picked for them, hide the form and leave Continue faded with no word of why.
 */
const OLD = { id: "00000000-0000-4000-8000-000000000001", name: "Kofi Mensah", phone: "0244123456", line1: "12 Ring Rd", line2: null, city: "Accra", region: "Greater Accra", postalCode: null };

test("an old saved address opens in the form with what is missing named, and can be fixed to continue", async ({ page }) => {
  await page.route("**/api/v1/me/addresses", (route) => route.fulfill({ json: { items: [OLD] } }));
  await page.goto("/search");
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`e2e-addr-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/checkout/);

  // the contact step explains itself too
  await page.getByLabel("Full name").fill("");
  await expect(page.getByTestId("step-missing")).toHaveCount(0); // nothing is shouted before the first try
  // the button looks faded but a tap still answers (Playwright needs `force` to press a button marked aria-disabled)
  await page.getByRole("button", { name: "Continue", exact: true }).click({ force: true });
  await expect(page.getByTestId("step-missing")).toContainText("Full name");
  await page.getByLabel("Full name").fill("Ama Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // delivery: the old address is listed as needing an update, was not picked, and the form is open
  await expect(page.getByText(/Needs updating: A US phone number, State, ZIP code/)).toBeVisible();
  await expect(page.getByTestId("address-form")).toBeVisible();
  await expect(page.getByTestId("step-missing")).toContainText("Street address");
  await page.getByRole("button", { name: "Continue", exact: true }).click({ force: true }); // pressing it names what to do instead of doing nothing
  await expect(page.getByLabel("City", { exact: true })).toHaveAttribute("aria-invalid", "true");

  // choosing the old address opens it in the form, filled in, with only the gaps left
  await page.locator("label").filter({ hasText: "Kofi Mensah" }).click();
  await expect(page.getByLabel("Street address", { exact: true })).toHaveValue("12 Ring Rd");
  await expect(page.getByTestId("step-missing")).toContainText("A US phone number, State, ZIP code");
  await page.getByLabel("State", { exact: true }).selectOption("TX");
  await page.getByLabel("ZIP code", { exact: true }).fill("78701");
  await page.getByLabel("Recipient phone").fill("(512) 555-0142");
  await expect(page.getByTestId("step-missing")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("button", { name: "Continue to payment" })).toBeVisible();
});
