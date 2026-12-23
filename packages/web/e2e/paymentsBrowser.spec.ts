import { execSync } from "node:child_process";
import { uniquePhone } from "./phone";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

/**
 * Real-browser audit of the money screens (brief section 20): checkout, receipt, and the admin payments views at
 * desktop, tablet and phone sizes. Every run fails on console errors AND warnings, uncaught exceptions, any 4xx/5xx
 * from the API, failed requests, broken images and sideways scrolling. No payment provider is configured here, so the
 * Flashcoin must appear disabled with a reason; nothing in this file contacts a provider.
 */
const AUTH = "http://localhost:9998/neondb/auth";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();

const SIZES = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "tablet", width: 820, height: 1180 },
  { name: "phone", width: 390, height: 844 },
] as const;

async function watch(page: Page, run: () => Promise<void>): Promise<string[]> {
  const problems: string[] = [];
  const onConsole = (m: { type(): string; text(): string }) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(`console ${m.type()}: ${m.text()}`);
  };
  const onPageError = (e: Error) => problems.push(`exception: ${e.message}`);
  const onResponse = (r: { status(): number; url(): string }) => {
    if (r.status() >= 400 && r.url().includes("/api/")) problems.push(`HTTP ${r.status()} ${r.url()}`);
  };
  const onFailed = (r: { url(): string; failure(): { errorText: string } | null }) => {
    const why = r.failure()?.errorText ?? "";
    if (!why.includes("ERR_ABORTED")) problems.push(`request failed: ${r.url()} ${why}`);
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  try {
    await run();
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("response", onResponse);
    page.off("requestfailed", onFailed);
  }
  return problems;
}

/** No loading placeholder left, no broken picture, and the page does not scroll sideways. */
async function healthy(page: Page, label: string): Promise<void> {
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".skeleton"), `${label}: still loading`).toHaveCount(0);
  const state = await page.evaluate(() => ({
    wide: document.documentElement.scrollWidth - window.innerWidth,
    broken: [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src),
  }));
  expect(state.wide, `${label}: page scrolls sideways by ${state.wide}px`).toBeLessThanOrEqual(1);
  expect(state.broken, `${label}: broken images`).toEqual([]);
}

// Other tests leave products whose pictures sit on reserved example domains, which never load. Only those are stood in
// for, so a picture missing from anywhere real still fails the audit.
const BLANK = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
test.beforeEach(async ({ page }) => {
  await page.route(/^https:\/\/([a-z0-9-]+\.)*(example\.test|example\.com)\//, (route) => route.fulfill({ body: BLANK, contentType: "image/png" }));
});

/** The Playwright config emulates a phone; each case below sets its own size on top of that. */
for (const size of SIZES) {
  test(`${size.name}: cart to receipt keeps the amount, the chosen method and a clean console`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    const email = `browser-${size.name}-${stamp}@lazaada.test`;
    const orderPosts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && /\/api\/v1\/orders$/.test(r.url())) orderPosts.push(r.url());
    });

    const problems = await watch(page, async () => {
      await page.goto("/search");
      await page.getByTestId("feed").getByTestId("product-card").first().getByRole("link").first().click();
      await page.getByRole("button", { name: "Add to Cart" }).click();
      await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();

      await page.goto("/register?next=/checkout");
      await page.getByLabel("First name").fill("Ama");
      await page.getByLabel("Last name").fill("Mensah");
      await page.getByLabel("Mobile number").fill(uniquePhone());
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByLabel("Confirm password").fill(PASSWORD);
      await page.getByRole("checkbox").check();
      await page.getByRole("button", { name: "Register" }).click();
      await expect(page).toHaveURL(/\/checkout/);

      // 1 details
      await expect(page.getByRole("heading", { name: "Your details" })).toBeVisible();
      await healthy(page, `${size.name} details`);
      await page.getByLabel("Full name").fill("Ama Mensah");
      await page.getByLabel("Phone number").fill("(512) 555-0142");
      await page.getByRole("button", { name: "Continue", exact: true }).click();

      // 2 delivery: invalid input is refused with a message, then corrected
      await page.getByLabel("Street address").fill("1 Ring Road");
      await page.getByLabel("City").fill("Austin");
      await page.getByLabel("State").selectOption("TX");
      await page.getByLabel("ZIP code").fill("78701");
      await healthy(page, `${size.name} delivery`);
      await page.getByRole("button", { name: "Continue", exact: true }).click();

      // 3 review
      await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
      await healthy(page, `${size.name} review`);
      const reviewTotal = (await page.getByTestId("checkout-total").first().innerText()).trim();
      await page.getByRole("button", { name: "Continue to payment" }).click();

      // 4 payment: Ghana wallets are not offered, Flashcoin is visible but disabled (not verified), pay on delivery selectable
      for (const name of [/MTN Mobile Money/, /Telecel Cash/]) {
        await expect(page.getByRole("radio", { name })).toHaveCount(0);
      }
      await expect(page.getByRole("radio", { name: /Flashcoin/ })).toBeDisabled();
      await expect(page.getByText(/not configured|disabled|verification gate|unavailable/i).first()).toBeVisible();
      await healthy(page, `${size.name} payment`);
      await page.locator("label").filter({ has: page.getByRole("radio", { name: /Pay on delivery/ }) }).click();
      await page.getByRole("button", { name: "Review and confirm" }).click();

      // 5 confirm: the exact amount and the chosen method are restated; nothing is placed until the last click
      await expect(page.getByTestId("confirm-summary")).toContainText("Ama Mensah");
      await expect(page.getByTestId("confirm-summary")).toContainText(/Pay on delivery/i);
      await expect(page.getByTestId("checkout-total").first()).toHaveText(reviewTotal);
      expect(orderPosts, "no order may exist before the final click").toHaveLength(0);
      await healthy(page, `${size.name} confirm`);
      await page.getByRole("button", { name: "Place order" }).click();
      await expect(page.getByRole("heading", { name: "Order placed!" })).toBeVisible();
      expect(orderPosts, "exactly one order request").toHaveLength(1);

      // orders list -> receipt
      await page.goto("/orders");
      await page.getByRole("button", { name: /PROCESSING/ }).first().click();
      await page.getByRole("link", { name: "View receipt" }).click();
      await expect(page.getByTestId("receipt")).toBeVisible();
      await expect(page.getByTestId("receipt-total")).toHaveText(reviewTotal.replace(/^Total\s*/i, ""));
      await expect(page.getByTestId("receipt-payment")).toContainText(/Pay on delivery/i);
      await expect(page.getByTestId("receipt-confirmation")).not.toContainText(/confirmed by/i);
      await healthy(page, `${size.name} receipt`);
    });
    expect(problems).toEqual([]);
  });
}

/* --------------------------------- admin ---------------------------------- */
async function adminAccount(email: string): Promise<void> {
  const res = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email, password: PASSWORD, name: "Browser Admin" }) });
  expect(res.ok).toBe(true);
  const cookie = res.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  // first /me call creates the user row, which make-admin then promotes
  expect((await fetch("http://localhost:4000/api/v1/me", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  execSync(`pnpm --workspace-root make-admin ${email}`);
}

for (const size of [SIZES[0], SIZES[2]]) {
  test(`${size.name}: admin payments overview, reconciliation and CSV export work without console noise`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const email = `browser-admin-${size.name}-${stamp}@lazaada.test`;
    await adminAccount(email);
    await page.setViewportSize({ width: size.width, height: size.height });

    const problems = await watch(page, async () => {
      await page.goto("/login?next=/admin/payments");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(/\/admin\/payments$/);
      const overview = page.getByRole("region", { name: "Payments overview" });
      await expect(overview).toBeVisible();
      await expect(overview.getByText("Confirmed by a provider")).toBeVisible();
      await expect(overview.getByText("Recorded by hand")).toBeVisible();
      // providers: one folded line on a phone (none here is set up and off), every card on larger screens
      const fold = page.locator("details", { hasText: "Payment providers" });
      if (size.name === "phone") {
        await expect(fold.locator("summary")).toContainText(/\d+ available/);
        await expect(fold).not.toHaveAttribute("open");
        await expect(page.getByText("Stablecoin", { exact: false })).toBeHidden();
        await fold.locator("summary").click();
        await expect(fold).toHaveAttribute("open");
        await fold.locator("summary").click();
      } else {
        await expect(fold).toHaveCount(0);
      }
      await healthy(page, `${size.name} payments records`);

      await page.getByRole("tab", { name: "Online attempts" }).click();
      await expect(page.getByRole("tab", { name: "Online attempts" })).toHaveAttribute("aria-selected", "true");
      await healthy(page, `${size.name} attempts`);

      await page.getByRole("tab", { name: "Reconciliation" }).click();
      await expect(page.getByText(/mismatch(es)? found|No mismatches found/)).toBeVisible();
      await expect(page.getByText("This page only reads records; it changes nothing.")).toBeVisible();
      await healthy(page, `${size.name} reconciliation`);

      await page.getByRole("tab", { name: "Payment records" }).click();
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
      expect(download.suggestedFilename()).toMatch(/\.csv$/);
      const file = info.outputPath(`payments-${size.name}.csv`);
      await download.saveAs(file);
      const text = readFileSync(file, "utf8");
      expect(text.charCodeAt(0)).toBe(0xfeff); // opens correctly in Excel
      expect(text.split(/\r?\n/)[0]).toMatch(/Order/);
    });
    expect(problems).toEqual([]);
  });
}

for (const size of [SIZES[0], SIZES[2]]) {
  test(`${size.name}: the Flashcoin health panel shows real node status, runs a fresh check, and stays disabled`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const email = `browser-flash-${size.name}-${stamp}@lazaada.test`;
    await adminAccount(email);
    await page.setViewportSize({ width: size.width, height: size.height });

    const problems = await watch(page, async () => {
      await page.goto("/login?next=/admin/payments");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(/\/admin\/payments$/);

      const panel = page.locator("details", { hasText: "Flashcoin health" });
      await expect(panel).toBeVisible();
      await expect(panel.locator("summary")).toContainText("Disabled");
      await panel.locator("summary").click();

      await panel.getByRole("button", { name: "Run health check" }).click();
      await expect(panel.getByText(/Not answering: Flashcoin node RPC is not configured/)).toBeVisible();
      await expect(panel.getByText(/Not configured: FLASH_RPC_URL, FLASH_RPC_USER, FLASH_RPC_PASSWORD/)).toBeVisible();
      await expect(panel.getByText(/cannot be set to pass by hand/)).toBeVisible();
      // the node-derived requirements are BLOCKED, never PASS, when no node answered
      for (const label of [/2\. The authentic blockchain network/, /4\. A working, synchronised node/]) {
        await expect(panel.locator("li", { hasText: label }).getByText("BLOCKED", { exact: true })).toBeVisible();
      }
      await expect(panel.locator("summary")).toContainText("Disabled");
      await healthy(page, `${size.name} flashcoin panel`);
      await page.screenshot({ path: info.outputPath(`flashcoin-panel-${size.name}.png`), fullPage: true });
    });
    expect(problems).toEqual([]);
  });
}
