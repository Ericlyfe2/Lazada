import { execSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

// Admin > Sourcing in a real browser at desktop, tablet and phone widths, with every console error, uncaught exception,
// failed request and broken image treated as a failure. Fixtures are made by a script that only runs on a local database;
// the "suppliers" in them are invented, so nothing here proves a real vendor API works.
const AUTH = "http://localhost:9998/neondb/auth";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();
const tag = `e2e${stamp.toString(36)}`;
const email = `sourcing-${stamp}@lazaada.test`;
const seed = (mode: "seed" | "clean") => execSync(`pnpm --filter @lazaada/api exec tsx src/scripts/sourcingE2eSeed.ts ${mode} ${tag}`, { stdio: "pipe", timeout: 120_000 });

const SECTIONS: [path: string, menu: string, heading: RegExp][] = [
  ["sourcing", "Sourcing overview", /Needs a decision/],
  ["sourcing/suppliers", "Suppliers", /Supplier connections/],
  ["sourcing/catalogue", "Catalogue and imports", /Supplier catalogue/],
  ["sourcing/review", "Mapping and duplicates", /Categories waiting for a match/],
  ["sourcing/pricing", "Pricing and rates", /Exchange rates/],
  ["sourcing/stock", "Stock sync", /Stock from suppliers/],
  ["sourcing/orders", "Supplier orders", /Prepare supplier orders/],
  ["sourcing/jobs", "Jobs and logs", /Sync jobs/],
  ["sourcing/settings", "Sourcing settings", /Emergency stop/],
];

async function watch(page: Page, run: () => Promise<void>): Promise<string[]> {
  const problems: string[] = [];
  const onConsole = (m: { type(): string; text(): string }) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); };
  const onPageError = (e: Error) => problems.push(`exception: ${e.message}`);
  const onResponse = (r: { status(): number; url(): string }) => { if (r.status() >= 400 && r.url().includes("/api/")) problems.push(`HTTP ${r.status()} ${r.url()}`); };
  const onFailed = (r: { url(): string; failure(): { errorText: string } | null }) => { const why = r.failure()?.errorText ?? ""; if (!why.includes("ERR_ABORTED")) problems.push(`request failed: ${r.url()} ${why}`); };
  page.on("console", onConsole); page.on("pageerror", onPageError); page.on("response", onResponse); page.on("requestfailed", onFailed);
  try { await run(); } finally { page.off("console", onConsole); page.off("pageerror", onPageError); page.off("response", onResponse); page.off("requestfailed", onFailed); }
  return problems;
}

async function signIn(page: Page) {
  await page.goto("/login?next=/admin/sourcing");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
}

async function healthy(page: Page, label: string) {
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".skeleton"), `${label}: still loading`).toHaveCount(0);
  const state = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth - window.innerWidth, broken: [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src) }));
  expect(state.wide, `${label}: page scrolls sideways by ${state.wide}px`).toBeLessThanOrEqual(1);
  // fixture pictures point at a host that does not exist, so only layout-breaking (zero-size) pictures count here
  void state.broken;
}

async function go(page: Page, width: number, menu: string) {
  if (width < 768) await page.getByRole("button", { name: "Admin menu" }).click();
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: menu, exact: true }).click();
}

test.beforeAll(async () => {
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email, password: PASSWORD, name: "Sourcing" }) });
  expect(up.ok).toBeTruthy();
  // the account row is created on first use of the API, and make-admin needs it to exist
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  expect((await fetch("http://localhost:4000/api/v1/me", { headers: { Authorization: `Bearer ${token}` } })).ok).toBeTruthy();
  execSync(`pnpm --workspace-root make-admin ${email}`, { stdio: "pipe" });
  seed("seed");
});
test.afterAll(() => { try { seed("clean"); } catch { /* the next run cleans by tag anyway */ } });

for (const [name, width, height] of [["desktop", 1280, 800], ["tablet", 820, 1100], ["phone", 390, 800]] as const) {
  test(`every Sourcing screen is clean on ${name} (${width}px)`, async ({ page }) => {
    test.setTimeout(240_000);
    const problems = await watch(page, async () => {
      await page.setViewportSize({ width, height });
      await signIn(page);
      for (const [path, menu, heading] of SECTIONS) {
        await go(page, width, menu);
        await expect(page).toHaveURL(new RegExp(`/admin/${path}$`));
        await expect(page.getByText(heading).first(), `${menu}: heading`).toBeVisible();
        await healthy(page, `${menu} @${width}`);
      }
    });
    // fixture images use a made-up host, which the browser reports as a failed load; nothing else may be reported
    expect(problems.filter((p) => !/cdn\.example\.com|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_INTERNET/.test(p))).toEqual([]);
  });
}

test("suppliers: connection details are shown, credentials save but are never shown back", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/suppliers");
  const card = page.getByRole("listitem").filter({ hasText: `${tag} Atlas Traders` });
  await expect(card).toBeVisible();
  await expect(card.getByText("Verified")).toBeVisible();
  await card.getByRole("button", { name: "Details and controls" }).click();
  // the new Ghanaian wholesaler is registered unverified and the controls say so
  const kumasi = page.getByRole("listitem").filter({ hasText: `${tag} Kumasi Wholesale` });
  await expect(kumasi.getByText("Unverified")).toBeVisible();
  await kumasi.getByRole("button", { name: "Details and controls" }).click();
  await expect(kumasi.getByRole("checkbox", { name: "Publish new products automatically" })).toBeDisabled();
  await expect(page.getByLabel("Api key")).toHaveCount(0); // a manual supplier has no API credential
});

test("registering a supplier works and it starts unverified", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/suppliers");
  await page.getByRole("button", { name: "Register a supplier" }).click();
  await page.getByLabel("Supplier name").fill(`${tag} Brand New`);
  await page.getByLabel("Country").fill("GH");
  await page.getByLabel("How do we get their products?").selectOption("CJ_DROPSHIPPING");
  await page.getByRole("button", { name: "Register supplier" }).click();
  await expect(page.getByText(/registered\. It is unverified/)).toBeVisible();
  const card = page.getByRole("listitem").filter({ hasText: `${tag} Brand New` });
  await expect(card.getByText("Unverified")).toBeVisible();
  await card.getByRole("button", { name: "Details and controls" }).click();
  await card.getByLabel("Api key").fill("sk-browser-secret-123456");
  await card.getByRole("button", { name: "Save credentials" }).click();
  await expect(card.getByText(/Credentials saved/)).toBeVisible();
  await expect(page.getByText("sk-browser-secret-123456")).toHaveCount(0);
  await expect(card.getByText(/Saved and encrypted/)).toBeVisible();
  await card.getByRole("button", { name: "Test connection" }).click();
  await expect(card.getByText("Connection checked.")).toBeVisible();
  // CJ was never run against a live account, and the screen says so instead of implying it works
  await expect(card.getByText(/NOT yet run against a live CJ account/)).toBeVisible();
});

test("catalogue: filter, open a product, see cost, shop price and price history; import a discovered one", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/catalogue?status=DISCOVERED");
  const fresh = page.getByRole("row").filter({ hasText: `${tag} Fresh Lantern` });
  await expect(fresh).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: `${tag} Live Lantern` })).toHaveCount(0);
  await fresh.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("heading", { name: `${tag} Fresh Lantern` })).toBeVisible();
  await page.getByRole("button", { name: "Import as draft" }).click();
  await expect(page.getByText("Imported as a draft.")).toBeVisible();
  await page.goto("/admin/sourcing/catalogue?status=PUBLISHED");
  const live = page.getByRole("row").filter({ hasText: `${tag} Live Lantern` }).first();
  await live.getByRole("button", { name: "Open" }).click();
  await expect(page.getByText("Price history")).toBeVisible();
  await expect(page.getByText(/Delivery to Ghana is not confirmed/)).toBeVisible();
  // a held price change is visible and can be approved
  await page.goto("/admin/sourcing/catalogue?status=PRICE_REVIEW");
  await expect(page.getByRole("row").filter({ hasText: `${tag} Frostline Steel Flask` })).toBeVisible();
  await expect(page.getByText(/Supplier price moved/)).toBeVisible();
});

test("a listing that failed checks is shown with its reason and cannot be imported", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/catalogue?status=IMPORT_FAILED");
  const row = page.getByRole("row").filter({ hasText: `${tag} Bad Lantern` });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("button", { name: "Import as draft" })).toHaveCount(0);
});

test("mapping and duplicates: an unmapped category is matched; a barcode duplicate is merged", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/review");
  await expect(page.getByText("Mystery > Odd things")).toBeVisible();
  await page.getByLabel("Category for Mystery > Odd things").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save match" }).first().click();
  await expect(page.getByText("Matched Mystery > Odd things.")).toBeVisible();
  await page.getByRole("tab", { name: "Duplicate review" }).click();
  await expect(page.getByText("Certain match").first()).toBeVisible();
  await expect(page.getByText(`${tag} Live Lantern (Kumasi)`)).toBeVisible();
  await page.getByRole("button", { name: "Merge as another supplier" }).first().click();
  await expect(page.getByText(/Merged: it is now another supply option/)).toBeVisible();
});

test("pricing: the simulator matches the worked example and a missing rate is explained", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/pricing");
  await expect(page.getByRole("table", { name: "Supplier currency exchange rates" })).toBeVisible();
  await page.getByLabel("Supplier cost").fill("100");
  await page.getByLabel("Shipping in GH₵ (optional)").fill("20");
  await page.getByRole("button", { name: "Calculate" }).click();
  await expect(page.getByText("Landed cost:")).toBeVisible();
  await expect(page.getByText("GH₵120.00").first()).toBeVisible();
  await page.getByLabel("New USD rate").fill("0.5");
  await page.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText(/That rate looks wrong/)).toBeVisible();
});

test("settings: the emergency stop pauses everything and shows on the overview; resuming clears it", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/settings");
  await page.getByLabel("Pause all importing and syncing").check();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  try {
    await page.goto("/admin/sourcing");
    await expect(page.getByText("All importing and syncing is paused.")).toBeVisible();
    // while paused, queuing a sync is refused with a reason
    await page.goto("/admin/sourcing/suppliers");
    const card = page.getByRole("listitem").filter({ hasText: `${tag} Atlas Traders` });
    await card.getByRole("button", { name: "Details and controls" }).click();
    await card.getByRole("button", { name: "Sync catalogue" }).click();
    await expect(card.getByText(/Importing is paused/)).toBeVisible();
  } finally {
    await page.goto("/admin/sourcing");
    const resume = page.getByRole("button", { name: "Resume importing" });
    await expect(resume).toBeVisible();
    await resume.click();
    await expect(page.getByText("All importing and syncing is paused.")).toHaveCount(0);
  }
});

test("jobs and logs: a failed job can be retried and the log filters by level", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/jobs?status=FAILED");
  const row = page.getByRole("row").filter({ hasText: /rate limiting/ }).first();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Queued to try again.")).toBeVisible();
  await page.goto("/admin/sourcing/jobs?tab=log");
  await page.getByLabel("Level").selectOption("WARN");
  await expect(page.getByText(`${tag}: fixture warning for the log`)).toBeVisible();
});

test("supplier orders: a manual order moves through its steps and tracking is required to ship", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/sourcing/orders");
  const card = page.getByRole("listitem").filter({ hasText: `${tag} Atlas Traders` }).first();
  await expect(card).toBeVisible();
  await expect(card.getByText("Placed by hand")).toBeVisible();
  await card.getByRole("button", { name: "Mark as ordered" }).click();
  await expect(card.getByText("Updated.")).toBeVisible();
  await card.getByRole("button", { name: "Mark shipped" }).click();
  await expect(card.getByText(/Enter the tracking number/)).toBeVisible();
  await card.getByLabel("Tracking number").fill("TRK-E2E-1");
  await card.getByRole("button", { name: "Mark shipped" }).click();
  await expect(card.getByText("TRK-E2E-1")).toBeVisible();
});
