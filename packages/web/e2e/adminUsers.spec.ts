import { execSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

// The admin "User Management & Security" screen, driven as a person would, with test accounts only.
const AUTH = "http://localhost:9998/neondb/auth";
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();
const adminEmail = `um-e2e-admin-${stamp}@lazaada.test`;
const phone = uniquePhone();

let customerId = "";
let customerCookie = "";

async function adminAccount(email: string) {
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email, password: PASSWORD, name: "UM Admin" }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } });
}

const meStatus = async () => (await fetch(`${API}/me`, { headers: { cookie: customerCookie } })).status;

test.beforeAll(async () => {
  await adminAccount(adminEmail);
  execSync(`pnpm --workspace-root make-admin ${adminEmail}`);
  const res = await fetch(`${API}/auth/signup/phone`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Esi", lastName: "Customer", phone, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  customerCookie = res.headers.getSetCookie().find((c) => c.startsWith("lz_session="))?.split(";")[0] ?? "";
  customerId = ((await (await fetch(`${API}/me`, { headers: { cookie: customerCookie } })).json()) as { id: string }).id;
});

async function openCustomer(page: Page) {
  await page.getByLabel("Search users").fill(phone.slice(1));
  await expect(page.getByRole("row", { name: new RegExp(phone.slice(1)) })).toBeVisible();
  await page.getByRole("row", { name: new RegExp(phone.slice(1)) }).getByRole("button", { name: "View" }).click();
  await expect(page.getByRole("dialog", { name: "User details" })).toBeVisible();
}

test("an admin suspends, revokes, resets, deletes and restores a customer", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`exception: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("status of 409")) problems.push(`console: ${m.text()}`); });

  await page.goto("/login?next=/admin/users");
  await page.getByLabel("Mobile number or email address").fill(adminEmail);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "User Management & Security" })).toBeVisible();
  await expect(page.getByText("Total users")).toBeVisible();

  await openCustomer(page);
  const dialog = page.getByRole("dialog", { name: "User details" });
  // the edit form is filled from the loaded account, and the stand-in email is never shown
  await expect(dialog.getByLabel("First name")).toHaveValue("Esi");
  await expect(dialog.getByText("phone.lazaada.invalid")).toHaveCount(0);
  expect(await meStatus()).toBe(200);

  // suspend: the customer's session stops working at once
  await dialog.getByLabel("Reason (optional)").first().fill("e2e check");
  await dialog.getByRole("button", { name: "SUSPENDED" }).click();
  await expect(page.getByRole("status")).toContainText("User marked suspended.");
  expect(await meStatus()).toBe(401);
  await dialog.getByRole("button", { name: "ACTIVE" }).click();
  await expect(page.getByRole("status")).toContainText("User marked active.");

  // sign in again, then revoke sessions
  const login = await fetch(`${API}/auth/login/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone, password: PASSWORD }) });
  expect(login.status).toBe(200);
  customerCookie = login.headers.getSetCookie().find((c) => c.startsWith("lz_session="))?.split(";")[0] ?? "";
  expect(await meStatus()).toBe(200);
  await dialog.getByRole("button", { name: "Revoke sessions" }).click();
  await expect(page.getByRole("status")).toContainText("Sessions revoked for this user.");
  expect(await meStatus()).toBe(401);

  // a phone-only account has no email, so a reset link is refused with a clear message
  await dialog.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("alert")).toContainText("no verified email");

  // the recent actions list shows what was done
  await expect(dialog.getByText("PATCH /users/" + customerId + "/status").first()).toBeVisible();

  // soft delete, then it is hidden from the active list and shown under Deleted
  page.on("dialog", (d) => void (d.type() === "prompt" ? d.accept("e2e cleanup") : d.accept()));
  await dialog.getByRole("button", { name: "Delete (soft)" }).click();
  await expect(page.getByRole("status")).toContainText("User deleted");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("row", { name: new RegExp(phone.slice(1)) })).toHaveCount(0);
  await page.getByRole("button", { name: "Deleted" }).click();
  await page.getByRole("row", { name: new RegExp(phone.slice(1)) }).getByRole("button", { name: "View" }).click();
  await page.getByRole("dialog", { name: "User details" }).getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("status")).toContainText("User restored.");

  // the customer can sign in again
  const again = await fetch(`${API}/auth/login/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone, password: PASSWORD }) });
  expect(again.status).toBe(200);
  expect(problems).toEqual([]);
});

/** A bearer token for an account that already exists in the fake Neon Auth. */
async function tokenFor(email: string): Promise<string> {
  const r = await fetch(`${AUTH}/sign-in/email`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: PASSWORD }) });
  const cookie = r.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  return ((await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string }).token;
}

test("a support agent can look at accounts but every change control is off", async ({ page }) => {
  const email = `um-e2e-support-${stamp}@lazaada.test`;
  await adminAccount(email);
  const supportId = ((await (await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${await tokenFor(email)}` } })).json()) as { id: string }).id;
  const res = await fetch(`${API}/admin/users/${supportId}/role`, {
    method: "PATCH", headers: { Authorization: `Bearer ${await tokenFor(adminEmail)}`, "content-type": "application/json" }, body: JSON.stringify({ isAdmin: true, role: "SUPPORT_AGENT" }),
  });
  expect(res.status).toBe(200);

  await page.goto("/login?next=/admin/users");
  await page.getByLabel("Mobile number or email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "User Management & Security" })).toBeVisible();
  await openCustomer(page);
  const dialog = page.getByRole("dialog", { name: "User details" });
  for (const name of ["Save profile", "Save role", "SUSPENDED", "Send reset link", "Revoke sessions", "Delete (soft)"]) {
    await expect(dialog.getByRole("button", { name })).toBeDisabled();
  }
});

// The emailed link is only ever shown to the customer, so the test plants a token (stored hashed, as the API does)
// and opens it the way the email's button would.
test("a reset link sets a new password once, and a used or made-up link is refused", async ({ page }) => {
  const { PrismaClient } = createRequire(new URL("../../api/package.json", import.meta.url))("@prisma/client") as typeof import("@prisma/client");
  const db = new PrismaClient();
  try {
    const resetPhone = uniquePhone();
    const res = await fetch(`${API}/auth/signup/phone`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ firstName: "Reset", lastName: "Tester", phone: resetPhone, password: PASSWORD }),
    });
    expect(res.status).toBe(201);
    const user = await db.user.findFirstOrThrow({ where: { phoneKey: { endsWith: resetPhone.slice(1) } } });
    const raw = randomBytes(32).toString("base64url");
    await db.passwordResetToken.create({
      data: { userId: user.id, tokenHash: createHash("sha256").update(raw).digest("hex"), expiresAt: new Date(Date.now() + 30 * 60_000), requestedBy: user.id, deliveryStatus: "SENT" },
    });

    await page.goto("/reset-password?token=not-a-real-token-at-all");
    await expect(page.getByText("invalid, expired, or has already been used")).toBeVisible();

    await page.goto(`/reset-password?token=${raw}`);
    await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
    await page.getByLabel("New password", { exact: true }).fill("short");
    await page.getByLabel("Confirm new password").fill("short");
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    const NEW = "Fresh-start9pass!";
    await page.getByLabel("New password", { exact: true }).fill(NEW);
    await page.getByLabel("Confirm new password").fill(NEW);
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page).toHaveURL(/\/login\?reset=1/);

    // the link is single use
    await page.goto(`/reset-password?token=${raw}`);
    await expect(page.getByText("invalid, expired, or has already been used")).toBeVisible();

    // old password no longer works, the new one does
    expect((await fetch(`${API}/auth/login/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: resetPhone, password: PASSWORD }) })).status).toBe(401);
    await page.goto("/login");
    await page.getByLabel("Mobile number or email address").fill(resetPhone);
    await page.getByLabel("Password", { exact: true }).fill(NEW);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/account/);
  } finally {
    await db.$disconnect();
  }
});
