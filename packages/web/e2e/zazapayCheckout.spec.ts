import { execSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { startFakeZazapay, type FakeZazapay } from "../../../scripts/fake-zazapay.mjs";
import { phoneKey, uniquePhone } from "./phone";

/**
 * Crypto through ZazaPay in a real browser: shown but not selectable on a small order; on a large one choose a coin and network, get an
 * address, change network, pay in two parts, and see the order paid. Then the wallet: add money, and staff credit
 * a deposit paid after it was cancelled. All in one file, because every test here needs the one port ZazaPay is on: scripts/fake-zazapay.mjs.
 */
const AUTH = "http://localhost:9998/neondb/auth";
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const phone = uniquePhone();
const adminEmail = `dep-e2e-admin-${Date.now()}@lazaada.test`;
let zaza: FakeZazapay;
test.beforeAll(async () => {
  zaza = await startFakeZazapay(9993);
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email: adminEmail, password: PASSWORD, name: "Deposit Admin" }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } });
  execSync(`pnpm --workspace-root make-admin ${adminEmail}`);
  const res = await fetch(`${API}/auth/signup/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstName: "Efua", lastName: "Member", phone, password: PASSWORD }) });
  expect(res.status).toBe(201);
});
test.afterAll(async () => { await zaza.close(); });

async function toPaymentStep(page: Page, search: string, payOnDelivery = true): Promise<void> {
  await page.goto(search);
  await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
  await page.getByRole("button", { name: "Add to Cart" }).click();
  await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await page.goto("/register?next=/checkout");
  await page.getByLabel("First name").fill("Ama");
  await page.getByLabel("Last name").fill("Mensah");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(`e2e-zaza-${Date.now()}@lazaada.test`);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/checkout/);
  await page.getByLabel("Full name").fill("Ama Mensah");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Street address").fill("1 Congress Ave");
  await page.getByLabel("City").fill("Austin");
  await page.getByLabel("State").selectOption("TX");
  await page.getByLabel("ZIP code").fill("78701");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue to payment" }).click();
  await expect(crypto(page)).toBeAttached();
  await expect(page.getByRole("radio", { name: /^Pay on delivery/ })).toHaveCount(payOnDelivery ? 1 : 0);
}
const crypto = (page: Page) => page.getByRole("radio", { name: /^Crypto \(USDT or USDC\)/ });

test("ZazaPay cannot be chosen under 50 dollars, and says why", async ({ page }) => {
  await toPaymentStep(page, "/search?maxPrice=2000");
  await expect(crypto(page)).toBeDisabled();
  await expect(page.getByText("For orders of $50.00 or more.")).toBeVisible();
  await expect(page.getByText("Service fee", { exact: true })).toBeVisible();
  await expect(page.getByTestId("checkout-tax")).toHaveText("$6.00");
});

test("a shop without pay on delivery: a small order is told there is no way to pay, and cannot go on", async ({ page }) => {
  // The live shop's setting. The test API has pay on delivery on for the other tests, so its answer is trimmed here.
  await page.route("**/api/v1/payments/methods", async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { methods: { id: string }[] };
    await route.fulfill({ response: res, json: { ...body, methods: body.methods.filter((m) => m.id === "zazapay" || m.id === "flash") } });
  });
  await toPaymentStep(page, "/search?maxPrice=2000", false);
  await expect(page.getByText(/pay on delivery/i)).toHaveCount(0);
  await expect(page.getByTestId("no-payment")).toBeVisible();
  await expect(page.getByRole("button", { name: "Review and confirm" })).toBeDisabled();
  await page.screenshot({ path: "test-results/no-payment.png", fullPage: true });
});

test("ZazaPay: choose a coin, change network, pay in two parts, order is paid", async ({ page }) => {
  await toPaymentStep(page, "/search?minPrice=6000");
  await expect(crypto(page)).not.toBeChecked(); // never chosen for them
  await page.locator("label").filter({ has: crypto(page) }).click();
  await page.getByLabel("Coin and network").selectOption("USDC_BASE");
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByTestId("exact-amount-note")).toContainText("USDC on Base");
  await page.getByRole("button", { name: /^Pay \$/ }).click();

  await expect(page).toHaveURL(/\/pay\/return\?attempt=/);
  await expect(page.getByRole("heading", { name: "Pay with USDC" })).toBeVisible();
  const first = await page.getByTestId("zaza-address").innerText();
  page.on("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Cancel or change network" }).click();
  await expect(page.getByRole("heading", { name: "Payment cancelled" })).toBeVisible();
  await expect(page.getByText(first)).toHaveCount(0);
  await page.getByLabel("Coin and network").selectOption("USDT_TRON");
  await page.getByRole("button", { name: "Try paying again" }).click();
  await expect(page.getByRole("heading", { name: "Pay with USDT" })).toBeVisible();
  const address = await page.getByTestId("zaza-address").innerText();
  expect(address).not.toBe(first);
  await page.screenshot({ path: "test-results/zazapay-address.png", fullPage: true });

  // leave, and come back the way a buyer would after sending from their wallet
  await page.goto("/orders");
  await page.locator("li > button").filter({ hasText: "$" }).first().click();
  await page.getByTestId("zaza-pay").click();
  await expect(page.getByTestId("zaza-address")).toHaveText(address);

  const payment = [...zaza.state.payments.values()].find((p) => p.address === address)!;
  zaza.receive(payment.id, 20);
  await page.getByRole("button", { name: "I have sent it, check now" }).click();
  await expect(page.getByTestId("zaza-part")).toContainText("20.00 USDT has arrived");
  await expect(page.getByTestId("zaza-amount")).toHaveText(`${(payment.price - 20).toFixed(2)} USDT`);
  await expect(page.getByRole("button", { name: "Cancel or change network" })).toHaveCount(0);

  zaza.receive(payment.id, payment.price - 20);
  await zaza.webhook("tenant.payment.confirmed", zaza.lookupView(zaza.find(payment.id)!));
  await page.getByRole("button", { name: "I have sent it, check now" }).click();
  await expect(page.getByRole("heading", { name: "Payment received" })).toBeVisible();
});

test("a member adds money with crypto, and staff credit a late one", async ({ page, browser }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const signIn = async (p: typeof page, who: string, next: string) => {
    await p.goto(`/login?next=${next}`);
    await p.getByLabel("Mobile number or email address").fill(who);
    await p.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await p.getByRole("button", { name: "Sign in", exact: true }).click();
  };
  const newest = () => [...zaza.state.payments.values()].at(-1)!;
  const confirmed = (id: string) => zaza.webhook("tenant.payment.confirmed", zaza.lookupView(zaza.find(id)!));

  await signIn(page, phone, "/wallet");
  const form = page.getByRole("form", { name: "Crypto deposit" });
  await form.getByLabel("Amount to add (GH₵)").fill("100");
  await form.getByRole("button", { name: "Get an address" }).click();
  await expect(form.getByRole("alert")).toContainText("The smallest crypto deposit is GH₵ 577");

  await form.getByLabel("Amount to add (GH₵)").fill("1000");
  await form.getByRole("button", { name: "Get an address" }).click();
  await expect(page.getByTestId("zaza-address")).toBeVisible();
  await expect(page.getByTestId("zaza-address")).toHaveText(newest().address);
  await expect(page.getByTestId("zaza-amount")).toHaveText("86.67935 USDT");
  await expect(page.getByTestId("wallet-balance")).toHaveText(/0\.00/);
  await page.screenshot({ path: "test-results/wallet-deposit.png", fullPage: true });
  zaza.receive(newest().id, newest().pay);
  expect(await confirmed(newest().id)).toBe(200);
  await page.getByRole("button", { name: "I have sent it, check now" }).click();
  await expect(page.getByTestId("deposit-result")).toContainText("was added to your wallet");
  await expect(page.getByTestId("wallet-balance")).toHaveText(/1,000\.00/);
  await expect(page.getByText(/^Crypto deposit \(DEP-/)).toHaveCount(1);

  page.on("dialog", (d) => void d.accept());
  await form.getByLabel("Amount to add (GH₵)").fill("700");
  await form.getByRole("button", { name: "Get an address" }).click();
  await page.getByRole("button", { name: "Cancel this deposit" }).click();
  await expect(page.getByTestId("deposit-result")).toContainText("cancelled");
  zaza.receive(newest().id, newest().pay);
  expect(await confirmed(newest().id)).toBe(200);
  await page.reload();
  await expect(page.getByText("being checked")).toBeVisible();
  await expect(page.getByTestId("wallet-balance")).toHaveText(/1,000\.00/);

  const staff = await (await browser.newContext()).newPage();
  await signIn(staff, adminEmail, "/admin/users");
  await staff.getByLabel("Search users").fill(phoneKey(phone));
  await staff.getByRole("row", { name: phoneKey(phone) }).getByRole("button", { name: "View" }).click();
  const panel = staff.getByRole("dialog", { name: "User details" });
  await panel.getByRole("tab", { name: "Money" }).click();
  await panel.getByRole("button", { name: /^Credit / }).click();
  await expect(panel.getByTestId("card-balance")).toContainText("1,700.00");
  await expect(panel.getByRole("button", { name: /^Credit / })).toHaveCount(0);
  await staff.screenshot({ path: "test-results/wallet-deposit-admin.png" });

  zaza.state.payouts = [
    { reference: "tpo_1", payment_reference: "PAY-example", status: "held", gross: "100.000000", fee: "1.000000", transfer_fee: "4.000000", net: "95.000000", tx_hash: null, created_at: "2026-12-21T10:09:15Z" },
    { reference: "tpo_2", status: "completed", gross: "60.000000", fee: "0.600000", transfer_fee: "4.000000", net: "55.400000", tx_hash: "ab".repeat(32), created_at: "2026-12-21T09:09:15Z" },
  ];
  await staff.goto("/admin/payments");
  const account = staff.getByRole("region", { name: "ZazaPay account" });
  await expect(account).toContainText("12.50 USDT");
  await expect(account).toContainText("Held by ZazaPay");
  await expect(account.getByRole("link", { name: "Transaction" })).toHaveAttribute("href", /tronscan\.org/);
  await staff.waitForLoadState("networkidle");
  await account.getByRole("link", { name: "Transaction" }).scrollIntoViewIfNeeded();
  await staff.waitForTimeout(1000);
  await staff.screenshot({ path: "test-results/zazapay-account.png" });
  await page.reload();
  await expect(page.getByTestId("wallet-balance")).toHaveText(/1,700\.00/);
  expect(problems).toEqual([]);
});
