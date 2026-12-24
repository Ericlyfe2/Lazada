import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

// The shop on a phone (Pixel 7): the bottom tabs, saving a product for later, asking about it, and the notifications panel.
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const phone = uniquePhone();

test.beforeAll(async () => {
  const res = await fetch(`${API}/auth/signup/phone`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Ama", lastName: "Shopper", phone, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
});

async function signIn(page: Page, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Mobile number or email address").fill(phone);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(next.replace(/[/?]/g, "\\$&")));
}

const firstProductSlug = async (): Promise<string> =>
  ((await (await fetch(`${API}/products?limit=1`)).json()) as { items: { slug: string }[] }).items[0]!.slug;

test("the bottom tabs are Home, Categories, Wishlist, Cart and Account", async ({ page }) => {
  await page.goto("/");
  const labels = (await page.getByRole("navigation", { name: "Main" }).locator("li a").allInnerTexts()).map((t) => t.trim());
  expect(labels).toEqual(["Home", "Categories", "Wishlist", "Cart", "Account"]);
});

test("a product saved for later stays saved, shows in the wishlist, and can be removed", async ({ page }) => {
  const slug = await firstProductSlug();
  await signIn(page, `/p/${slug}`);
  const heart = page.getByTestId("wishlist-toggle");
  await expect(heart).toHaveAttribute("aria-pressed", "false");
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByTestId("wishlist-toggle")).toHaveAttribute("aria-pressed", "true");
  const title = (await page.getByRole("heading", { level: 1 }).first().innerText()).replace(/^LazMall/, "").trim();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Wishlist" }).click();
  await expect(page).toHaveURL(/\/wishlist$/);
  await expect(page.getByText(title).first()).toBeVisible();
  await page.goto(`/p/${slug}`);
  await page.getByTestId("wishlist-toggle").click();
  await expect(page.getByTestId("wishlist-toggle")).toHaveAttribute("aria-pressed", "false");
});

test("Chat on a product opens a support message already about that item", async ({ page }) => {
  const slug = await firstProductSlug();
  await page.goto(`/p/${slug}`);
  const title = (await page.getByRole("heading", { level: 1 }).first().innerText()).replace(/^LazMall/, "").trim();
  await page.getByTestId("ask-about-item").click();
  await expect(page).toHaveURL(/\/support\?about=/);
  await expect(page.getByLabel("Subject")).toHaveValue(`Question about ${title}`.slice(0, 120));
  await expect(page.getByLabel("Topic")).toHaveValue("PRODUCTS");
});

test("the notifications panel stays on screen on a phone", async ({ page }) => {
  await signIn(page, "/support");
  await page.getByTestId("notification-bell").filter({ visible: true }).first().click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
});
