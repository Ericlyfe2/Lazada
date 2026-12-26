import { createRequire } from "node:module";
import { devices, expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

// The Account page and everything behind it, against the real API and database: every link leads somewhere, every list
// belongs to the person signed in, and two people using one browser never see each other's things.
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const sizes = { phone: devices["Pixel 7"], desktop: devices["Desktop Chrome"] };

interface Person { phone: string; cookie: string }
interface Item { id: string; slug: string; title: string }

async function newPerson(firstName: string): Promise<Person> {
  const phone = uniquePhone();
  const res = await fetch(`${API}/auth/signup/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstName, lastName: "Hub", phone, password: PASSWORD }) });
  expect(res.status).toBe(201);
  return { phone, cookie: (res.headers.getSetCookie()[0] ?? "").split(";")[0]! };
}

const as = async <T>(p: Person, method: string, path: string, body?: object): Promise<T> => {
  const res = await fetch(`${API}${path}`, { method, headers: { cookie: p.cookie, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  expect(res.ok, `${method} ${path}: ${res.status}`).toBe(true);
  return (res.status === 204 ? undefined : await res.json()) as T;
};

/** Products nobody else in the test run is likely to have on screen. */
const products = async (sort: string, limit = 6): Promise<Item[]> => ((await (await fetch(`${API}/products?inStock=true&sort=${sort}&limit=${limit}`)).json()) as { items: Item[] }).items;

async function signIn(page: Page, p: Person, next = "/account") {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Mobile number or email address").fill(p.phone);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(next.replace(/[/?]/g, "\\$&")));
}

function watch(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("response", (r) => { if (r.url().includes("/api/v1/") && r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  return problems;
}

const buy = (p: Person, item: Item) => as(p, "POST", "/cart/items", { productId: item.id, qty: 1 }).then(() =>
  as<{ id: string }>(p, "POST", "/orders", { address: { name: "Ann Hub", phone: p.phone, line1: "12 Oak Street", city: "Austin", region: "TX", postalCode: "78701" }, paymentMethod: "cod" }));

async function deliver(orderId: string) {
  const { PrismaClient } = createRequire(new URL("../../api/package.json", import.meta.url))("@prisma/client") as typeof import("@prisma/client");
  const db = new PrismaClient();
  await db.shipment.updateMany({ where: { orderId }, data: { status: "DELIVERED" } });
  await db.order.update({ where: { id: orderId }, data: { status: "DELIVERED" } });
  await db.$disconnect();
}

for (const [name, device] of Object.entries(sizes)) {
  test.describe(name, () => {
    test.use({ viewport: device.viewport, userAgent: device.userAgent, hasTouch: device.hasTouch, isMobile: device.isMobile });

    test("every link on the Account page opens a working page", async ({ page }) => {
      test.setTimeout(180_000);
      const ann = await newPerson("Ann");
      await signIn(page, ann);
      const problems = watch(page);
      await expect(page.getByRole("heading", { level: 1, name: "Ann Hub" })).toBeVisible();
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(page.getByRole("link", { name: /Affiliates.*Not open yet/ })).toBeVisible();
      await expect(page.getByTestId("best-sellers").getByTestId("product-card").first()).toBeVisible();
      const main = page.getByRole("main");
      const hrefs = [...new Set(await main.locator("a[href^='/']").evaluateAll((a) => a.map((x) => x.getAttribute("href")!)))].filter((h) => !h.startsWith("/p/"));
      for (const to of ["/wishlist", "/orders", "/orders?view=to_pay", "/orders?view=processing", "/orders?view=shipped", "/orders?view=to_review", "/orders?view=returns", "/wallet", "/rewards", "/vouchers", "/coins", "/payment-methods", "/search?deals=true", "/sell", "/mall", "/#flash-sale", "/live", "/affiliates", "/games", "/image-search", "/support"]) expect(hrefs).toContain(to);
      for (const to of hrefs) {
        await page.goto(to);
        await expect(page.getByRole("main").getByRole("heading").first(), to).toBeVisible();
        await expect(page.getByText(/We couldn't find that page\.|Something went wrong/), to).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), to).toBeLessThanOrEqual(1);
        expect((await page.getByRole("main").getByRole("heading").first().boundingBox())!.x, to).toBeGreaterThanOrEqual(0);
      }
      await page.goto("/account");
      await page.getByRole("button", { name: "Show more" }).click();
      await page.getByRole("button", { name: "Show less" }).click();
      await expect(page.getByRole("link", { name: /Affiliates/ })).toHaveCount(0);
      expect(problems).toEqual([]);
    });
  });
}

test("two people on one browser never see each other's things", async ({ page }) => {
  const [ann, ben] = [await newPerson("Ann"), await newPerson("Ben")];
  const [saved, viewed, carted] = (await products("newest")) as [Item, Item, Item];
  await buy(ann, carted);
  await as(ann, "POST", "/cart/items", { productId: carted.id, qty: 2 });
  await signIn(page, ann, `/p/${viewed.slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(viewed.title);
  await page.goto("/search?sort=newest");
  await page.getByRole("button", { name: `Save ${saved.title} to wishlist`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove ${saved.title} from wishlist`, exact: true })).toBeVisible();
  await page.goto("/account");
  await expect(page.getByTestId("account-wishlist-count")).toHaveText("1 saved");
  await expect(page.getByTestId("recently-viewed").getByText(viewed.title)).toBeVisible();
  await expect(page.getByRole("link", { name: "Processing, 1" })).toBeVisible();

  // from here on, nothing of Ann's may be on the page, in either person's hands
  const nothingOfAnns = async () => {
    await expect(page.getByTestId("recently-viewed")).toContainText("Products you view will appear here.");
    await expect(page.getByTestId("account-wishlist-count")).not.toContainText("saved");
    await expect(page.getByRole("link", { name: "Processing", exact: true })).toBeVisible();
    await expect(page.getByLabel(/items in cart/)).toHaveCount(0);
    await expect(page.getByText("Ann Hub")).toHaveCount(0);
  };
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Register" })).toBeVisible();
  await nothingOfAnns();
  // no reload between the two people: this is where the old app showed one the other's lists
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Mobile number or email address").fill(ben.phone);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ben Hub" })).toBeVisible();
  await nothingOfAnns();
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Wishlist" }).click();
  await expect(page.getByText("You haven't saved any products yet.")).toBeVisible();
  await nav.getByRole("link", { name: "Cart" }).click();
  await expect(page.getByText("Your cart is waiting for something special.")).toBeVisible();
  await nav.getByRole("link", { name: "Account" }).click();
  await page.getByRole("link", { name: /View all orders/ }).click();
  await expect(page.getByText("You haven't placed any orders yet.")).toBeVisible();
  await page.goto("/vouchers");
  await expect(page.getByRole("heading", { level: 1, name: "Vouchers" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Yours", exact: true })).toHaveCount(0);

  // and Ann's are all still there when she returns
  await page.goto("/account");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Register" })).toBeVisible();
  await signIn(page, ann);
  await expect(page.getByTestId("account-wishlist-count")).toHaveText("1 saved");
  await expect(page.getByTestId("recently-viewed").getByText(viewed.title)).toBeVisible();
  await page.getByRole("button", { name: "Clear list" }).click();
  await expect(page.getByTestId("recently-viewed")).toContainText("Products you view will appear here.");
  await page.reload();
  await expect(page.getByTestId("recently-viewed")).toContainText("Products you view will appear here.");
});

test("a guest's viewed products stay in their tab and are not handed to the account that signs in", async ({ page }) => {
  const ann = await newPerson("Ann");
  const [seen] = (await products("newest")) as [Item];
  await page.goto(`/p/${seen.slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(seen.title);
  await page.goto("/account");
  await expect(page.getByTestId("recently-viewed").getByText(seen.title)).toBeVisible();
  await signIn(page, ann);
  await expect(page.getByTestId("recently-viewed")).toContainText("Products you view will appear here.");
});

test("signing out in one tab signs out the other", async ({ context, page }) => {
  const ann = await newPerson("Ann");
  await signIn(page, ann);
  const other = await context.newPage();
  await other.goto("/account");
  await expect(other.getByRole("heading", { level: 1, name: "Ann Hub" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(other.getByRole("link", { name: "Register" })).toBeVisible();
  await expect(other.getByText("Ann Hub")).toHaveCount(0);
});

test("a saved product shows the same heart everywhere, survives a reload and moves to the cart", async ({ page }) => {
  const ann = await newPerson("Ann");
  const [a, b] = (await products("newest")) as [Item, Item];
  await signIn(page, ann, "/search?sort=newest");
  for (const p of [a, b]) await page.getByRole("button", { name: `Save ${p.title} to wishlist`, exact: true }).click();
  await expect(page.getByLabel("2 products saved")).toBeVisible();
  await page.goto(`/p/${a.slug}`);
  await expect(page.getByTestId("wishlist-toggle")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/wishlist");
  await expect(page.getByTestId("wishlist-item")).toHaveCount(2);
  const row = page.getByTestId("wishlist-item").filter({ hasText: a.title });
  await row.getByRole("button", { name: "Move to cart" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByLabel("1 items in cart")).toBeVisible();
  await page.getByRole("button", { name: `Remove ${b.title} from wishlist`, exact: true }).first().click();
  await expect(page.getByText("You haven't saved any products yet.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("You haven't saved any products yet.")).toBeVisible();
  await page.goto("/cart");
  await expect(page.getByTestId("cart-line")).toHaveCount(1);
  await expect(page.getByTestId("cart-line")).toContainText(a.title);
});

test("a delivered order is reviewed and a return is asked for", async ({ page }) => {
  const ann = await newPerson("Ann");
  const [item] = (await products("newest")) as [Item];
  const order = await buy(ann, item);
  await signIn(page, ann);
  await page.getByRole("link", { name: "Processing, 1" }).click();
  await expect(page.getByRole("tab", { name: "Processing" })).toHaveAttribute("aria-selected", "true");
  await page.locator("li > button").filter({ hasText: item.title }).click();
  await expect(page.getByRole("dialog", { name: "Order details" }).getByRole("link", { name: new RegExp(item.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })).toHaveAttribute("href", `/p/${item.slug}`);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Order details" })).toHaveCount(0);
  await page.getByRole("tab", { name: "To pay" }).click();
  await expect(page.getByText("No order is waiting for payment.")).toBeVisible();

  await deliver(order.id);
  await page.goto("/account");
  await page.getByRole("link", { name: "To Review, 1" }).click();
  const form = page.getByTestId("to-review").filter({ hasText: item.title });
  await form.getByRole("button", { name: "Send review" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choose how many stars.");
  await form.getByRole("radio", { name: "4 stars, good" }).check({ force: true });
  const words = `Works as the page says (${Date.now()})`;
  await form.getByLabel("Your review").fill(words);
  await form.getByRole("button", { name: "Send review" }).click();
  await expect(page.getByRole("list", { name: "Your reviews" })).toContainText(words);
  await page.goto(`/p/${item.slug}`);
  await expect(page.getByText(words)).toBeVisible();

  await page.goto("/orders?view=returns");
  await page.getByTestId("can-return").getByRole("button", { name: "Ask to return" }).click();
  await page.getByLabel("Reason").selectOption("DAMAGED");
  await page.getByLabel("What is wrong").fill("The strap is torn.");
  await page.getByRole("button", { name: "Send request" }).click();
  const requests = page.getByRole("list", { name: "Your return requests" });
  await expect(requests).toContainText(order.id.slice(0, 8).toUpperCase());
  await expect(page.getByTestId("can-return")).toHaveCount(0);
  await requests.getByRole("link").first().click();
  await expect(page.getByTestId("support-thread")).toContainText("The strap is torn.");
  await page.goto("/account");
  await expect(page.getByRole("link", { name: "Returns, 1" })).toBeVisible();
});

test("when the API fails, the page says so and offers another try", async ({ page }) => {
  const ann = await newPerson("Ann");
  const [item] = (await products("newest")) as [Item];
  await signIn(page, ann);
  const refuse = (path: string) => page.route(path, (r) => r.fulfill({ status: 503, json: { error: { code: "DOWN", message: "The shop is busy. Try again." } } }));
  await refuse("**/api/v1/me/account-summary");
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't load the numbers for your account." })).toBeVisible();
  await page.unroute("**/api/v1/me/account-summary");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("link", { name: /Wallet.*GH₵ 0\.00/ })).toBeVisible();

  // a heart that could not be saved goes back to how it was
  await page.goto("/search?sort=newest");
  await refuse(`**/api/v1/wishlist/${item.id}`);
  await page.getByRole("button", { name: `Save ${item.title} to wishlist`, exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The shop is busy. Try again." })).toBeVisible();
  await expect(page.getByRole("button", { name: `Save ${item.title} to wishlist`, exact: true })).toHaveAttribute("aria-pressed", "false");

  // signing out needs the shop: until it answers, the person is told they are still signed in
  await page.goto("/account");
  await refuse("**/api/v1/auth/logout");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "You are still signed in" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Ann Hub" })).toBeVisible();
});

test("a profile change is saved to the account", async ({ page }) => {
  const ann = await newPerson("Ann");
  await signIn(page, ann);
  await page.getByRole("button", { name: "Edit profile" }).click();
  await page.getByLabel("First name").fill("Annette");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Annette Hub" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Annette Hub" })).toBeVisible();
});

test("leaving the page right after Sign out still signs out", async ({ page }) => {
  await signIn(page, await newPerson("Ann"));
  await expect(page.getByRole("heading", { level: 1, name: "Ann Hub" })).toBeVisible();
  const sent = page.waitForRequest("**/api/v1/auth/logout");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/account");
  expect((await sent).headers()["authorization"]).toBeUndefined();
  await expect(page.getByRole("link", { name: "Register" })).toBeVisible();
});

test("an email account is told that it is still signed in when the sign-in service cannot end the session", async ({ page }) => {
  await page.goto("/register?next=/account");
  await page.getByLabel("First name").fill("Ann");
  await page.getByLabel("Last name").fill("Hub");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`signout-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ann Hub" })).toBeVisible();

  await page.route("**/auth/sign-out", (r) => r.fulfill({ status: 503, json: { message: "down" } }));
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "You are still signed in" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Ann Hub" })).toBeVisible();

  await page.unroute("**/auth/sign-out");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Register" })).toBeVisible();
});
