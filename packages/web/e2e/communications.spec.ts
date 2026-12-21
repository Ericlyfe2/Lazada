import { execSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

// Admin > Communications, used the way staff would: the four channels, a provider check before switching on,
// and a retry run by hand. The test server has throwaway push keys and a cron secret; WhatsApp and Twilio are
// left unset, so their cards must say so and offer no switch.
const AUTH = "http://localhost:9998/neondb/auth";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();
const adminEmail = `comm-e2e-admin-${stamp}@lazaada.test`;
const shots = process.env["E2E_SHOTS"];

test.beforeAll(async () => {
  await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email: adminEmail, password: PASSWORD, name: "Comms Admin" }) });
  // the account row is made on first contact with the API
  const up = await fetch(`${AUTH}/sign-in/email`, { method: "POST", body: JSON.stringify({ email: adminEmail, password: PASSWORD }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  await fetch("http://localhost:4000/api/v1/me", { headers: { Authorization: `Bearer ${token}` } });
  execSync(`pnpm --workspace-root make-admin ${adminEmail}`);
});

async function signIn(page: Page, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Mobile number or email address").fill(adminEmail);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("staff check a channel before switching it on, and run the retry queue by hand", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`exception: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 409/.test(m.text())) problems.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });

  await signIn(page, "/admin/communications");
  await expect(page.getByRole("heading", { name: "Communications" })).toBeVisible();
  const card = (ch: string) => page.getByTestId(`channel-${ch}`);

  // not set up: says which settings are missing (names only) and offers no switch
  await expect(page.getByTestId("status-WHATSAPP")).toHaveText("Not set up");
  await expect(card("WHATSAPP")).toContainText("WHATSAPP_ACCESS_TOKEN");
  await expect(page.getByTestId("status-VOICE")).toHaveText("Not set up");
  await expect(card("VOICE").getByRole("button", { name: "Check connection" })).toBeDisabled();

  // push: set up but off; switching on needs a passing check first
  await expect(page.getByTestId("status-PUSH")).toHaveText("Off");
  await expect(card("PUSH").getByRole("button", { name: "Switch on" })).toBeDisabled();
  await card("PUSH").getByRole("button", { name: "Check connection" }).click();
  await expect(card("PUSH").getByRole("status")).toContainText("Check passed");
  await expect(page.getByTestId("status-PUSH")).toHaveText("Checked, switched off");
  await card("PUSH").getByRole("button", { name: "Switch on" }).click();
  await expect(page.getByTestId("status-PUSH")).toHaveText("On");
  await expect(card("PUSH")).toContainText("subject");
  await expect(card("PUSH")).not.toContainText(/private/i);

  // the retry queue: checked, switched on, then run by hand; the run is listed
  await card("RETRIES").getByRole("button", { name: "Check connection" }).click();
  await card("RETRIES").getByRole("button", { name: "Switch on" }).click();
  await expect(page.getByTestId("status-RETRIES")).toHaveText("On");
  await page.getByRole("button", { name: "Run retries now" }).click();
  await expect(page.getByRole("region", { name: "Retry queue" }).getByRole("status")).toHaveText(/Retry run finished|Another run is in progress/);
  await expect(page.getByTestId("comm-run").first()).toContainText("manual");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  if (shots) await page.screenshot({ path: `${shots}/communications-phone.png`, fullPage: true });

  // leave the shared test database as found
  await card("PUSH").getByRole("button", { name: "Switch off" }).click();
  await expect(page.getByTestId("status-PUSH")).not.toHaveText("On");
  await card("RETRIES").getByRole("button", { name: "Switch off" }).click();
  await expect(page.getByTestId("status-RETRIES")).not.toHaveText("On");
  expect(problems).toEqual([]);
});
