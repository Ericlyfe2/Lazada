import { execSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN_ROLES, can, type AdminPermission, type AdminRole } from "@lazaada/shared";

// Opens every admin section as every staff role and fails on anything the browser would show a developer:
// console errors, uncaught exceptions, failed requests, broken images or a page that scrolls sideways.
const AUTH = "http://localhost:9998/neondb/auth";
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();

const SECTIONS: [path: string, label: string, needs: AdminPermission][] = [
  ["overview", "Overview", "overview:view"], ["activity", "Activity", "activity:view"], ["sellers", "Sellers", "shops:view"],
  ["products", "Products", "products:view"], ["categories", "Categories", "products:view"], ["orders", "Orders", "orders:view"],
  ["deliveries", "Deliveries", "orders:view"],
  ["payments", "Payments", "payments:view"], ["invoices", "Invoices", "payments:view"], ["finance", "Finance", "finance:view"], ["payouts", "Payouts", "payouts:view"], ["vouchers", "Vouchers", "vouchers:view"],
  ["fx", "FX rates", "finance:view"], ["users", "User Management & Security", "customers:view"],
];

async function account(email: string): Promise<{ id: string; token: string }> {
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email, password: PASSWORD, name: "Sweep" }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  const me = (await (await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { id: string };
  return { id: me.id, token };
}

/** Everything the browser reports while `run` executes. */
async function watch(page: Page, run: () => Promise<void>): Promise<string[]> {
  const problems: string[] = [];
  const onConsole = (m: { type(): string; text(): string }) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); };
  const onPageError = (e: Error) => problems.push(`exception: ${e.message}`);
  const onResponse = (r: { status(): number; url(): string }) => { if (r.status() >= 400 && r.url().includes("/api/")) problems.push(`HTTP ${r.status()} ${r.url()}`); };
  const onFailed = (r: { url(): string; failure(): { errorText: string } | null }) => {
    const why = r.failure()?.errorText ?? "";
    if (!why.includes("ERR_ABORTED")) problems.push(`request failed: ${r.url()} ${why}`);
  };
  page.on("console", onConsole); page.on("pageerror", onPageError); page.on("response", onResponse); page.on("requestfailed", onFailed);
  try { await run(); } finally {
    page.off("console", onConsole); page.off("pageerror", onPageError); page.off("response", onResponse); page.off("requestfailed", onFailed);
  }
  return problems;
}

async function signIn(page: Page, email: string) {
  await page.goto("/login?next=/admin/overview");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Admin" })).toBeVisible();
}

const menuLink = (page: Page, label: string) => page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: label, exact: true });

/** Opens a section the way a person does: through the menu, in the drawer on a phone. No page reload. */
async function open(page: Page, width: number, label: string) {
  if (width < 768) await page.getByRole("button", { name: "Admin menu" }).click();
  await menuLink(page, label).click();
}

/** A screen is healthy when it settled, has no broken pictures and does not scroll the whole page sideways. */
async function healthy(page: Page, label: string) {
  await page.waitForLoadState("networkidle");
  // a loading placeholder may still be on screen for a moment after the network goes quiet
  await expect(page.locator(".skeleton"), `${label}: still loading`).toHaveCount(0);
  const state = await page.evaluate(() => ({
    wide: document.documentElement.scrollWidth - window.innerWidth,
    broken: [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src),
  }));
  expect(state.wide, `${label}: page scrolls sideways by ${state.wide}px`).toBeLessThanOrEqual(1);
  expect(state.broken, `${label}: broken images`).toEqual([]);
}

const people = {} as Record<AdminRole, { email: string; id: string }>;
let superToken = "";

test.beforeAll(async () => {
  for (const role of ADMIN_ROLES) {
    const email = `sweep-${role.toLowerCase().replace(/_/g, "")}-${stamp}@lazaada.test`;
    const { id, token } = await account(email);
    people[role] = { email, id };
    if (role === "SUPER_ADMIN") superToken = token;
  }
  execSync(`pnpm --workspace-root make-admin ${people.SUPER_ADMIN.email}`);
  for (const role of ADMIN_ROLES) {
    if (role === "SUPER_ADMIN") continue;
    const res = await fetch(`${API}/admin/users/${people[role].id}`, {
      method: "PATCH", headers: { Authorization: `Bearer ${superToken}`, "content-type": "application/json" }, body: JSON.stringify({ isAdmin: true, role }),
    });
    expect(res.status, `granting ${role}`).toBe(200);
  }
});

for (const role of ADMIN_ROLES) {
  test(`${role}: every section it may open is clean, the rest are refused`, async ({ page }) => {
    test.setTimeout(180_000);
    const problems = await watch(page, async () => {
      await signIn(page, people[role].email);
      // the super admin is also checked at desktop width, everyone at phone width
      const widths = role === "SUPER_ADMIN" ? [1280, 360] : [360];
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        for (const [path, label, needs] of SECTIONS) {
          if (can(role, needs)) {
            await open(page, width, label);
            await expect(page).toHaveURL(new RegExp(`/admin/${path}$`));
            await expect(page.getByText("Your role cannot open this section.")).toHaveCount(0);
            await healthy(page, `${role} ${path} @${width}`);
          } else {
            // not in the menu, so the only way there is a typed address
            await expect(menuLink(page, label)).toHaveCount(0);
            await page.goto(`/admin/${path}`);
            await expect(page.getByText("Your role cannot open this section.")).toBeVisible();
          }
        }
      }
    });
    expect(problems).toEqual([]);
  });
}

test("a shop's page opens from the list and a bad id gives an error screen, not a crash", async ({ page }) => {
  const problems = await watch(page, async () => {
    await signIn(page, people.SUPER_ADMIN.email);
    await page.goto("/admin/sellers");
    await page.getByRole("link", { name: /^Open / }).first().click();
    await expect(page).toHaveURL(/\/admin\/sellers\/[0-9a-f-]{36}$/);
    await healthy(page, "shop page");
    await page.goto("/admin/sellers/not-a-real-id");
    await expect(page.getByText("Could not load this shop.")).toBeVisible();
  });
  // the bad id is answered 404 on purpose; nothing else may fail
  expect(problems.filter((p) => !p.includes("not-a-real-id") && !p.startsWith("console: Failed to load resource"))).toEqual([]);
});
