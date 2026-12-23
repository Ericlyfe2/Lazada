import { execSync } from "node:child_process";
import { uniquePhone } from "./phone";
import { expect, test } from "@playwright/test";

const ADMIN = { email: `admin-${Date.now()}@lazaada.test`, password: "Passw0rd!23" };

test("admin adds a product, edits its price inline, sees it in US dollars on the storefront, then archives it", async ({ page }) => {
  const title = `E2E Admin Item ${Date.now()}`;

  // sign up, promote the account the same way the owner would, then sign in again
  await page.goto("/register");
  await page.getByLabel("First name").fill("Ada");
  await page.getByLabel("Last name").fill("Admin");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByLabel("Confirm password").fill(ADMIN.password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/account/);
  execSync(`pnpm --workspace-root make-admin ${ADMIN.email}`);
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());

  await page.goto("/admin/products");
  await expect(page).toHaveURL(/\/login\?next=\/admin/);
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
  const sections = page.getByRole("navigation", { name: "Admin sections" });
  // wide screens: the grouped sidebar is always there
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(sections.getByRole("link", { name: "FX rates" })).toBeInViewport({ ratio: 1 });
  await expect(sections.getByRole("heading", { name: "Money" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Admin menu" })).toBeHidden();
  // phones: the same sections sit in a drawer that closes after a choice
  await page.setViewportSize(phone);
  await expect(sections).toBeHidden();
  await page.getByRole("button", { name: "Admin menu" }).click();
  await page.keyboard.press("Escape");
  await expect(sections).toBeHidden();
  await page.getByRole("button", { name: "Admin menu" }).click();
  await sections.getByRole("link", { name: "Products" }).click();
  await expect(sections).toBeHidden();

  // on a phone the list is short cards, a dozen to a page, all closed, and the add form waits behind a button
  const cards = page.getByRole("list", { name: "Products" }).getByRole("listitem");
  await expect(cards).toHaveCount(12);
  await expect(cards.first().getByRole("button", { expanded: false })).toBeVisible();
  await expect(page.getByLabel("New product title")).toHaveCount(0);
  await page.getByRole("button", { name: "New product" }).click();
  await page.getByLabel("New product title").fill(title);
  await page.getByLabel("New product price in USD").fill("12.34");
  await page.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByRole("status")).toHaveText("Product added.");
  await expect(page.getByLabel("New product title")).toHaveCount(0);

  // a search that finds exactly one product opens its card by itself; tapping its line closes and reopens it
  await page.getByLabel("Filter products").fill(title);
  await expect(cards).toHaveCount(1);
  await page.getByRole("button", { name: `Close ${title}` }).click();
  await expect(page.getByRole("button", { name: `Edit price of ${title}`, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: `Open ${title}` }).click();
  const priceBtn = page.getByRole("button", { name: `Edit price of ${title}`, exact: true });
  await expect(priceBtn).toHaveText("12.34");

  // invalid price is rejected by the server and shown inline
  await priceBtn.click();
  await page.getByLabel(`price of ${title}`, { exact: true }).fill("1.999");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");

  await priceBtn.click();
  await page.getByLabel(`price of ${title}`, { exact: true }).fill("20.00");
  await page.keyboard.press("Enter");
  await expect(priceBtn).toHaveText("20.00");

  await page.goto(`/search?q=${encodeURIComponent(title)}`);
  await expect(page.getByTestId("price").first()).toContainText("$");

  await page.goto("/admin/products");
  await page.getByLabel("Filter products").fill(title);
  const status = page.getByLabel(`status of ${title}`, { exact: true });
  await status.selectOption("ARCHIVED");
  await expect(status).toHaveValue("ARCHIVED");
  await page.goto(`/search?q=${encodeURIComponent(title)}`);
  await expect(page.getByText("No products match your search.")).toBeVisible();
});

test("a signed-in shopper cannot open the admin area", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("First name").fill("Sho");
  await page.getByLabel("Last name").fill("Pper");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`shopper-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/account/);
  await page.goto("/admin/products");
  await expect(page.getByText("Admins only.")).toBeVisible();
});
