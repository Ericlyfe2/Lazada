import { execSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

// A buyer, a delivery person on a phone, and an admin: one parcel from checkout to the door.
const AUTH = "http://localhost:9998/neondb/auth";
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();
const email = (who: string) => `dlv-${who}-${stamp}@lazaada.test`;
// a blank picture stands in for the street-map tiles, so the test never calls the real map server
const BLANK = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function account(who: string): Promise<string> {
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email: email(who), password: PASSWORD, name: who }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } });
  return token;
}

async function signedIn(browser: Browser, who: string, next: string, at: { latitude: number; longitude: number }): Promise<Page> {
  const context = await browser.newContext({ geolocation: at, permissions: ["geolocation"] });
  await context.route("https://tile.openstreetmap.org/**", (route) => route.fulfill({ body: BLANK, contentType: "image/png" }));
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`${next}$`));
  return page;
}

test("a parcel is assigned, tracked on the map and handed over with the buyer's code", async ({ browser }) => {
  await account("admin");
  await account("rider");
  const token = await account("buyer");
  execSync(`pnpm --workspace-root make-admin ${email("admin")}`);

  // the buyer orders with pay on delivery
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const { items } = (await (await fetch(`${API}/products?sort=sold&limit=20`)).json()) as { items: { id: string }[] };
  let added = false;
  for (const p of items) {
    added = (await fetch(`${API}/cart/items`, { method: "POST", headers, body: JSON.stringify({ productId: p.id, qty: 1 }) })).ok;
    if (added) break;
  }
  expect(added).toBe(true);
  const address = { name: "Dana Buyer", phone: uniquePhone(), line1: "1 Congress Ave", city: "Austin", region: "TX", postalCode: "78701" };
  const order = (await (await fetch(`${API}/orders`, { method: "POST", headers, body: JSON.stringify({ address, paymentMethod: "cod" }) })).json()) as { id: string };
  const number = order.id.slice(0, 8).toUpperCase();

  // the admin adds the delivery person and gives them the parcel
  const admin = await signedIn(browser, "admin", "/admin/deliveries", { latitude: 30.27, longitude: -97.74 });
  const people = admin.getByRole("button", { name: /^Delivery people/ });
  if ((await people.getAttribute("aria-expanded")) === "false") await people.click();
  await admin.getByLabel("Delivery person's account email or mobile").fill(email("rider"));
  await admin.getByLabel("Vehicle").fill("Motorbike");
  await admin.getByRole("button", { name: "Add delivery person" }).click();
  await expect(admin.getByRole("button", { name: "Add delivery person" })).toBeEnabled();
  const choose = admin.getByLabel(`Delivery person for order ${number}`);
  await choose.selectOption((await choose.locator("option", { hasText: email("rider") }).getAttribute("value"))!);
  await admin.getByRole("listitem").filter({ hasText: number }).getByRole("button", { name: "Assign" }).click();
  await expect(admin.getByRole("listitem").filter({ hasText: number })).toHaveCount(0);

  // the buyer opens tracking from My orders and pins their door
  const buyer = await signedIn(browser, "buyer", "/orders", { latitude: 30.2, longitude: -97.67 });
  await buyer.locator("ul button").first().click();
  await buyer.getByRole("link", { name: "Track package" }).click();
  await expect(buyer.getByRole("heading", { name: "Delivery person assigned" })).toBeVisible();
  const code = (await buyer.getByTestId("delivery-code").innerText()).replace(/\D/g, "");
  expect(code).toHaveLength(4);
  await buyer.getByRole("button", { name: "Pin my location" }).click();
  await expect(buyer.getByText("Your drop-off pin is set.")).toBeVisible();

  // the delivery person picks up, which starts sharing their position
  const rider = await signedIn(browser, "rider", "/deliveries", { latitude: 30.27, longitude: -97.74 });
  const job = rider.getByRole("listitem").filter({ hasText: `Order ${number}` });
  await expect(job.getByText(/Pay on delivery: collect \$/)).toBeVisible();
  await job.getByRole("button", { name: "I've picked it up" }).click();
  await expect(rider.getByText(/Sharing\. Last sent at/)).toBeVisible({ timeout: 30_000 });

  // the buyer sees them coming, on the map and in words
  await expect(buyer.getByRole("heading", { name: "Parcel picked up" })).toBeVisible({ timeout: 20_000 });
  await expect(buyer.getByRole("group", { name: "Delivery map" })).toBeVisible({ timeout: 20_000 });
  await expect(buyer.getByText(/About \d+ min away/)).toBeVisible({ timeout: 20_000 });
  expect(await buyer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // a wrong code is refused; the right one completes it
  await job.getByLabel("Customer's 4-digit code").fill(code === "0000" ? "1111" : "0000");
  await job.getByRole("button", { name: "Complete delivery" }).click();
  await expect(rider.getByRole("alert")).toContainText("does not match");
  await job.getByLabel("Customer's 4-digit code").fill(code);
  await job.getByRole("button", { name: "Complete delivery" }).click();
  await expect(job.getByText("Delivered", { exact: true })).toBeVisible();
  await expect(buyer.getByRole("heading", { name: "Delivered" })).toBeVisible({ timeout: 20_000 });
  await expect(buyer.getByTestId("delivery-code")).toHaveCount(0);

  for (const p of [admin, buyer, rider]) await p.context().close();
});
