import { execSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { phoneKey, uniquePhone } from "./phone";

// The member panel, the member's own wallet and support pages, and product pricing, driven as people would.
const AUTH = "http://localhost:9998/neondb/auth";
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();
const adminEmail = `mp-e2e-admin-${stamp}@lazaada.test`;
const phone = uniquePhone();
const key = phoneKey(phone);
const productTitle = `Priced Item ${stamp}`;
const shots = process.env["E2E_SHOTS"];

async function adminToken(): Promise<string> {
  const r = await fetch(`${AUTH}/sign-in/email`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: adminEmail, password: PASSWORD }) });
  const cookie = r.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  return ((await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string }).token;
}

test.beforeAll(async () => {
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email: adminEmail, password: PASSWORD, name: "Panel Admin" }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } });
  execSync(`pnpm --workspace-root make-admin ${adminEmail}`);
  const res = await fetch(`${API}/auth/signup/phone`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Efua", lastName: "Member", phone, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
});

/** Collects anything the page complains about, apart from refusals the tests ask for on purpose. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`exception: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/status of (403|409)/.test(m.text())) problems.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  return problems;
}

async function signIn(page: Page, who: string, next: string) {
  await page.goto(`/login?next=${next}`);
  await page.getByLabel("Mobile number or email address").fill(who);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

async function openMember(page: Page) {
  await page.getByLabel("Search users").fill(key);
  await page.getByRole("row", { name: key }).getByRole("button", { name: "View" }).click();
  const panel = page.getByRole("dialog", { name: "User details" });
  await expect(panel.getByTestId("member-name")).toHaveText(key);
  await expect(panel.getByRole("tab", { name: "Profile" })).toHaveAttribute("aria-selected", "true");
  return panel;
}

async function memberContext(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, phone, "/wallet");
  await expect(page.getByRole("heading", { name: "My wallet" })).toBeVisible();
  return page;
}

test("staff run a member's account and the member sees their side of it", async ({ page, browser }) => {
  test.setTimeout(75_000);
  const problems = watch(page);
  const member = await memberContext(browser);
  const memberProblems = watch(member);

  // the member asks for a deposit and starts a support conversation
  await member.getByLabel("Amount (GH₵)").fill("40");
  await member.getByLabel("Your payment reference").fill("MoMo 998877");
  await member.getByRole("button", { name: "Send request" }).click();
  await expect(member.getByRole("status")).toContainText("Request sent");
  await expect(member.getByTestId("wallet-balance")).toHaveText("GH₵ 0.00");
  await noSidewaysScroll(member);
  await member.goto("/support");
  const chat = member.locator("#support-chat");
  await chat.getByRole("button", { name: "Start a new conversation" }).click();
  await chat.getByLabel("Subject").fill("Where is my parcel");
  await chat.getByLabel("Message").fill("It has not come yet.");
  await chat.getByRole("button", { name: "Send message" }).click();
  await expect(chat.getByTestId("support-thread")).toContainText(/Your reference is LZD-SUP-\d{6}/);

  await signIn(page, adminEmail, "/admin/users");
  await expect(page.getByRole("heading", { name: "User Management & Security" })).toBeVisible();
  const panel = await openMember(page);
  await expect(panel).toContainText(/LZD-WAL-\d+/);
  await expect(panel.getByText("Cannot be viewed. Use Reset Password.")).toBeVisible();
  await noSidewaysScroll(page);
  if (shots) await page.screenshot({ path: `${shots}/member-phone.png` });
  await panel.getByRole("tab", { name: "Money" }).click();
  await expect(panel.getByTestId("card-balance")).toContainText("GH₵ 0.00");
  await expect(panel.getByTestId("card-promo")).toContainText("Not withdrawable");

  // credit the wallet, with a review step
  await panel.getByRole("button", { name: "Adjust wallet" }).click();
  await panel.getByLabel("Amount (GH₵)").fill("150.50");
  await panel.getByLabel("Reason").fill("Opening credit");
  await panel.getByRole("button", { name: "Review adjustment" }).click();
  await expect(panel.getByTestId("adjust-review")).toContainText("GH₵ 0.00 → GH₵ 150.50");
  await panel.getByRole("button", { name: "Confirm adjustment" }).click();
  await expect(panel.getByTestId("card-balance")).toContainText("GH₵ 150.50");

  // a debit larger than the balance is refused
  await panel.getByRole("button", { name: "Adjust wallet" }).click();
  await panel.getByLabel("Type").selectOption("DEBIT");
  await panel.getByLabel("Amount (GH₵)").fill("999");
  await panel.getByLabel("Reason").fill("Too much");
  await panel.getByRole("button", { name: "Review adjustment" }).click();
  await panel.getByRole("button", { name: "Confirm adjustment" }).click();
  await expect(panel.getByRole("alert")).toContainText("cannot go below zero");
  await panel.getByRole("button", { name: "Back" }).click();
  await panel.getByRole("form", { name: "Adjust wallet" }).getByRole("button", { name: "Cancel" }).click();

  // approve the member's deposit
  await panel.getByRole("tab", { name: "Money" }).click();
  await panel.getByRole("button", { name: "Approve" }).click();
  await expect(panel.getByTestId("card-deposits")).toContainText("GH₵ 40.00");
  await expect(panel.getByTestId("card-balance")).toContainText("GH₵ 190.50");

  await panel.getByRole("tab", { name: "Adjustments" }).click();
  await expect(panel.getByRole("row", { name: /Opening credit/ })).toContainText("+GH₵ 150.50");
  await expect(panel.getByRole("row", { name: /Deposit/ })).toHaveCount(0);

  // the member's conversations are listed read-only; replies happen in the Support Centre
  await panel.getByRole("tab", { name: "Tickets" }).click();
  await expect(panel.getByText("Where is my parcel")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Open in Support Centre" })).toHaveAttribute("href", /\/admin\/support\?c=/);

  // permissions are saved, and the member is refused by the server
  await panel.getByRole("checkbox", { name: "Can request withdrawals" }).uncheck();
  await expect(panel.getByRole("status")).toContainText("Can request withdrawals: off.");
  await member.goto("/wallet");
  await member.getByRole("combobox", { name: /^Request/ }).selectOption("WITHDRAWAL");
  await expect(member.getByText("Withdrawals are turned off")).toBeVisible();
  await expect(member.getByRole("button", { name: "Send request" })).toBeDisabled();
  await expect(member.getByTestId("wallet-balance")).toHaveText("GH₵ 190.50");

  // the note: unsaved changes are not lost by accident, and saved ones come back
  const note = panel.getByLabel("Internal note (members never see this)");
  await note.fill("Prefers phone calls.");
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("dialog", { name: "Discard the unsaved note?" }).getByRole("button", { name: "Cancel" }).click();
  await expect(note).toHaveValue("Prefers phone calls.");
  await panel.getByRole("button", { name: "Save note" }).click();
  await expect(panel.getByRole("status")).toContainText("Note saved.");
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toHaveCount(0);
  const again = await openMember(page);
  await expect(again.getByLabel("Internal note (members never see this)")).toHaveValue("Prefers phone calls.");

  await again.getByRole("tab", { name: "Audit" }).click();
  await expect(again.getByText(/wallet\/adjustments/).first()).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await again.getByRole("tab", { name: "Profile" }).click();
  await noSidewaysScroll(page);
  if (shots) await page.screenshot({ path: `${shots}/member-desktop.png` });
  await page.setViewportSize({ width: 820, height: 1000 });
  await noSidewaysScroll(page);

  expect(problems).toEqual([]);
  expect(memberProblems).toEqual([]);
  await member.context().close();
});

test("a product's price follows the supplier's cost, not a competitor's", async ({ page }) => {
  const problems = watch(page);
  const auth = { Authorization: `Bearer ${await adminToken()}`, "content-type": "application/json" };
  const cats = (await (await fetch(`${API}/admin/categories`, { headers: auth })).json()) as { items: { id: string; slug: string }[] };
  const sellers = (await (await fetch(`${API}/admin/products/sellers`, { headers: auth })).json()) as { items: { id: string }[] };
  const made = await fetch(`${API}/admin/products`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ title: productTitle, categoryId: cats.items.find((c) => c.slug === "computers")!.id, sellerId: sellers.items[0]!.id, price: "1499.99", stock: 3 }),
  });
  const { id, slug } = (await made.json()) as { id: string; slug: string };

  await signIn(page, adminEmail, "/admin/products");
  await page.getByLabel("Filter products").fill(productTitle);
  await page.getByRole("button", { name: `Pricing for ${productTitle}` }).click();
  const panel = page.getByRole("dialog", { name: "Product pricing" });
  await panel.getByLabel("Competitor price (USD)").fill("2389");
  await panel.getByLabel("Competitor", { exact: true }).fill("A US shop");
  await expect(panel.getByTestId("price-preview")).toContainText("Cost unverified");
  await panel.getByLabel("Supplier", { exact: true }).fill("Test Supplier");
  await panel.getByLabel("Supplier cost (USD)").fill("1000");
  await panel.getByLabel("International shipping (USD)").fill("100");
  await panel.getByLabel("Other expenses (USD)").fill("50");
  await panel.getByLabel("Profit margin (%)").fill("20");
  await expect(panel.getByTestId("price-preview")).toContainText("selling price $1437.50, profit $287.50");
  await panel.getByRole("button", { name: "Save pricing" }).click();
  await expect(panel.getByRole("status")).toContainText("Pricing saved.");
  await expect(panel).toContainText("Shoppers pay $1499.99");
  await panel.getByRole("button", { name: "Confirm cost and set price" }).click();
  await expect(panel).toContainText("Shoppers pay $1437.50");
  await noSidewaysScroll(page);
  if (shots) await page.screenshot({ path: `${shots}/pricing-phone.png` });

  await page.goto(`/p/${slug}`);
  await expect(page.getByText("$1,437.50").first()).toBeVisible();
  await expect(page.getByText("2,389")).toHaveCount(0);

  // tidy up so the item does not stay in the shop
  await fetch(`${API}/admin/products/${id}`, { method: "PATCH", headers: auth, body: JSON.stringify({ status: "ARCHIVED" }) });
  expect(problems).toEqual([]);
});
