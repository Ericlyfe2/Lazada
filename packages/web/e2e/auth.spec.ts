import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "Passw0rd!23";
const NEW_PASSWORD = "Lazaada-Shop-2026";

async function register(page: Page, email: string, password = PASSWORD) {
  await page.goto("/register");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
}

test("a new account can register, sign out, and sign back in", async ({ page }) => {
  const email = `signup-${Date.now()}@lazaada.test`;
  await register(page, email);
  await expect(page).toHaveURL(/\/account/);
  await expect(page.getByRole("heading", { name: "Ama Mensah" })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/account/);
  await expect(page.getByRole("heading", { name: "Ama Mensah" })).toBeVisible();
});

test("signing up twice with the same email is refused", async ({ page }) => {
  const email = `dupe-${Date.now()}@lazaada.test`;
  await register(page, email);
  await expect(page).toHaveURL(/\/account/);

  await page.getByRole("button", { name: "Sign out" }).click();
  await register(page, email);
  await expect(page.getByRole("alert")).toContainText("An account with that email already exists.");
  await expect(page).toHaveURL(/\/register/);
});

test("a wrong password is refused without revealing which field was wrong", async ({ page }) => {
  const email = `wrongpass-${Date.now()}@lazaada.test`;
  await register(page, email);
  await expect(page).toHaveURL(/\/account/);
  await page.getByRole("button", { name: "Sign out" }).click();

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("NotThePassword1!");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("Email or password is incorrect.");
  await expect(page).toHaveURL(/\/login/);
});

test("an account that needs verification receives a code and can then sign in", async ({ page }) => {
  const email = `verify-${Date.now()}@unverified.test`;
  await register(page, email);
  await expect(page).toHaveURL(/\/verify-email/);
  await expect(page.getByText("Verify your email")).toBeVisible();

  await page.getByLabel("Verification code").fill("000000");
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page.getByRole("alert")).toContainText("invalid or has expired");

  await page.getByLabel("Verification code").fill("123456");
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page).toHaveURL(/\/account/);
  await expect(page.getByRole("heading", { name: "Ama Mensah" })).toBeVisible();
});

test("signing in to an unverified account leads to the code screen", async ({ page }) => {
  const email = `signin-${Date.now()}@unverified.test`;
  await register(page, email);
  await expect(page).toHaveURL(/verify-email/);

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/verify-email/);
  await page.getByLabel("Verification code").fill("123456");
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page).toHaveURL(/account/);
});

test("a shopper can request a reset code, set a new password, and use it", async ({ page }) => {
  const email = `reset-${Date.now()}@lazaada.test`;
  await register(page, email);
  await expect(page).toHaveURL(/\/account/);
  await page.getByRole("button", { name: "Sign out" }).click();

  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset code" }).click();
  await expect(page).toHaveURL(/\/reset-password/);

  await page.getByLabel("Reset code").fill("999999");
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm new password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("alert")).toContainText("invalid or has expired");

  await page.getByLabel("Reset code").fill("123456");
  await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm new password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page).toHaveURL(/\/login\?reset=1/);
  await expect(page.getByText("Your password was reset.")).toBeVisible();

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/account/);
});

test("protected pages bounce guests to sign in and return them afterwards", async ({ page }) => {
  await page.goto("/orders");
  await expect(page).toHaveURL(/\/login\?next=.*orders/);
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/\/register\?next=%2Forders/);

  await page.getByLabel("First name").fill("Kojo");
  await page.getByLabel("Last name").fill("Boateng");
  await page.getByLabel("Email").fill(`next-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/orders/);
});

test("sign-in rejects an off-site next destination", async ({ page }) => {
  const email = `open-redirect-${Date.now()}@lazaada.test`;
  await register(page, email);
  await expect(page).toHaveURL(/\/account/);
  await page.getByRole("button", { name: "Sign out" }).click();

  await page.goto("/login?next=//example.com");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/account/);
});

test("the sign-up form validates names, password strength and terms before calling the provider", async ({ page }) => {
  await page.goto("/register");
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByText("First name is required.")).toBeVisible();
  await expect(page.getByText("Last name is required.")).toBeVisible();
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();
  await expect(page.getByText("Please accept the Terms and Privacy Policy.")).toBeVisible();

  await page.getByLabel("Password", { exact: true }).fill("short");
  await expect(page.getByTestId("password-strength")).toContainText("Too short");
});
