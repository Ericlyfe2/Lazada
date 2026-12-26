import { execSync } from "node:child_process";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

// Customer support, driven as people would: a member and an agent talking, a guest using the floating button,
// a message sent while offline, and the contact links.
const AUTH = "http://localhost:9998/neondb/auth";
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const stamp = Date.now();
const agentEmail = `sup-e2e-agent-${stamp}@lazaada.test`;
const phone = uniquePhone();
const subject = `Lost parcel ${stamp}`;
const shots = process.env["E2E_SHOTS"];
let agentId = "";

test.beforeAll(async () => {
  const up = await fetch(`${AUTH}/sign-up/email`, { method: "POST", body: JSON.stringify({ email: agentEmail, password: PASSWORD, name: "Support Agent" }) });
  const cookie = up.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const { token } = (await (await fetch(`${AUTH}/token`, { headers: { cookie } })).json()) as { token: string };
  agentId = ((await (await fetch(`${API}/me`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { id: string }).id;
  execSync(`pnpm --workspace-root make-admin ${agentEmail}`);
  const res = await fetch(`${API}/auth/signup/phone`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ firstName: "Kofi", lastName: "Customer", phone, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
});

/** Anything the page complains about. Going offline on purpose makes the browser log failed requests, which are expected. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`exception: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/ERR_INTERNET_DISCONNECTED|Failed to fetch|status of 409/.test(m.text())) problems.push(`console: ${m.text()}`); });
  page.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  return problems;
}

async function signIn(page: Page, who: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Mobile number or email address").fill(who);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function newPage(browser: Browser) {
  const context = await browser.newContext();
  return context.newPage();
}

const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

test("a member and an agent talk, with read receipts, notes, a notification and a rating", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const agentProblems = watch(page);
  const member = await newPage(browser);
  const memberProblems = watch(member);

  // the member's support centre: one number for WhatsApp and calls
  await signIn(member, phone, "/support");
  await expect(member.getByRole("heading", { name: "Customer support", level: 1 })).toBeVisible();
  await expect(member.getByTestId("support-intro")).toContainText("Need help with something? Our support team is here to assist you.");
  await expect(member.getByTestId("option-whatsapp")).toHaveAttribute("href", "https://wa.me/15715041126");
  await expect(member.getByTestId("option-call")).toHaveAttribute("href", "tel:+15715041126");
  await expect(member.getByTestId("option-call")).toContainText("+1 (571) 504-1126");
  await noSidewaysScroll(member);

  const chat = member.locator("#support-chat");
  await chat.getByRole("button", { name: "Start a new conversation" }).click();
  await chat.getByLabel("Topic").selectOption("DELIVERY");
  await chat.getByLabel("Subject").fill(subject);
  await chat.getByLabel("Message").fill("My parcel has not arrived.");
  await chat.getByRole("button", { name: "Send message" }).click();
  const thread = chat.getByTestId("support-thread");
  await expect(thread.getByTestId("msg-auto")).toContainText(/Thank you for contacting Lazaada Support\. Your message has been received\. Your reference is LZD-SUP-\d{6}/);
  const reference = (await thread.getByTestId("support-reference").textContent())!;
  await expect(thread.getByTestId("msg-state").last()).toHaveText(/Sent|Delivered/);
  if (shots) await member.screenshot({ path: `${shots}/support-member-phone.png` });

  // the agent finds it by reference, takes it and replies
  await signIn(page, agentEmail, "/admin/support");
  await expect(page.getByRole("heading", { name: "Customer Support Centre" })).toBeVisible();
  // the new conversation has already raised an alert for the agent
  await expect(page.getByTestId("notification-bell").filter({ visible: true }).first().getByTestId("notification-count")).toBeVisible();
  await page.getByLabel("Search conversations").fill(reference);
  await page.getByTestId("support-inbox").getByRole("button", { name: new RegExp(reference) }).click();
  const work = page.getByRole("region", { name: "Conversation" });
  await expect(work).toContainText("My parcel has not arrived.");
  await expect(work.getByLabel("Category")).toHaveValue("DELIVERY");
  // the member sees the agent has read the message
  await expect(thread.getByTestId("msg-state").last()).toHaveText("Read");

  await work.getByLabel("Assigned to").selectOption(agentId);
  await expect(work.getByRole("status")).toContainText("Assigned.");
  await work.getByRole("radio", { name: "Internal note" }).click();
  await work.getByLabel("Internal note").fill(`Courier checked ${stamp}`);
  await work.getByRole("button", { name: "Add note" }).click();
  await expect(work.getByTestId("msg-note")).toContainText(`Courier checked ${stamp}`);
  // support has no money controls: the customer panel only links to the pages that have their own permissions
  await expect(work.getByRole("button", { name: /mark.*paid|refund|approve|adjust|withdraw/i })).toHaveCount(0);

  // the member is elsewhere when the reply comes, and the bell tells them
  await member.goto("/wallet");
  await work.getByRole("radio", { name: /Reply to customer/ }).click();
  await work.getByLabel("Reply").fill("Your parcel ships today.");
  await work.getByRole("button", { name: "Send", exact: true }).click();
  await expect(work.getByTestId("msg-message").last()).toContainText("Your parcel ships today.");
  const bell = member.getByTestId("notification-bell").filter({ visible: true }).first();
  await expect(bell.getByTestId("notification-count")).toBeVisible({ timeout: 40_000 });
  await bell.click();
  await member.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: new RegExp(reference) }).first().click();
  await expect(member).toHaveURL(/\/support\?c=/);
  const opened = member.getByTestId("support-thread");
  await expect(opened).toContainText("Your parcel ships today.");
  await expect(opened).not.toContainText(`Courier checked ${stamp}`);
  await expect(bell.getByTestId("notification-count")).toHaveCount(0, { timeout: 30_000 });

  // the agent sees typing, then the member's answer arrives without a reload
  await opened.getByLabel("Message").pressSequentially("Thank", { delay: 50 });
  await expect(work.getByTestId("typing")).toBeVisible();
  await opened.getByLabel("Message").fill("Thank you!");
  await opened.getByLabel("Message").press("Enter");
  await expect(work.getByText("Thank you!")).toBeVisible();

  // signing out and back in brings the same conversation back
  await member.goto("/account");
  await member.getByRole("button", { name: "Sign out" }).click();
  await expect(member.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await signIn(member, phone, "/support");
  await member.locator("#support-chat").getByRole("list", { name: "Your conversations" }).getByRole("button", { name: new RegExp(subject) }).click();
  await expect(opened).toContainText("Your parcel ships today.");
  await expect(opened.getByTestId("msg-message").filter({ hasText: "Thank you!" })).toHaveCount(1);

  // resolved, then rated by the member
  await work.getByLabel("Status").selectOption("RESOLVED");
  await expect(work.getByRole("status")).toContainText("Status changed.");
  await expect(opened.getByRole("button", { name: "5 out of 5" })).toBeVisible();
  await opened.getByRole("button", { name: "5 out of 5" }).click();
  await expect(opened).toContainText("Thanks for rating this conversation 5 out of 5.");
  await expect(work).toContainText("rated 5/5");
  await noSidewaysScroll(page);
  if (shots) await page.screenshot({ path: `${shots}/support-agent-phone.png` });
  await page.setViewportSize({ width: 1280, height: 900 });
  await noSidewaysScroll(page);
  if (shots) await page.screenshot({ path: `${shots}/support-agent-desktop.png` });

  expect(agentProblems).toEqual([]);
  expect(memberProblems).toEqual([]);
  await member.context().close();
});

test("a message sent while offline is kept, retried once back online, and arrives once", async ({ page }) => {
  const problems = watch(page);
  await signIn(page, phone, "/support");
  const chat = page.locator("#support-chat");
  await chat.getByRole("button", { name: "Start a new conversation" }).click();
  await chat.getByLabel("Subject").fill(`Offline ${stamp}`);
  await chat.getByLabel("Message").fill("First message.");
  await chat.getByRole("button", { name: "Send message" }).click();
  const thread = chat.getByTestId("support-thread");
  await expect(thread.getByTestId("support-reference")).toHaveText(/LZD-SUP-\d{6}/);

  await page.context().setOffline(true);
  await thread.getByLabel("Message").fill(`Are you there ${stamp}?`);
  await thread.getByLabel("Message").press("Enter");
  await expect(thread.getByRole("alert")).toContainText("Not sent");
  await expect(thread.getByRole("status")).toContainText("Reconnecting");
  await page.context().setOffline(false);
  await thread.getByRole("button", { name: "Retry" }).click();
  await expect(thread.getByTestId("msg-message").filter({ hasText: `Are you there ${stamp}?` })).toHaveCount(1);
  await expect(thread.getByRole("status")).toHaveCount(0);
  await page.reload();
  await page.getByRole("list", { name: "Your conversations" }).getByRole("button", { name: new RegExp(`Offline ${stamp}`) }).click();
  await expect(page.getByTestId("support-thread").getByTestId("msg-message").filter({ hasText: `Are you there ${stamp}?` })).toHaveCount(1);
  expect(problems).toEqual([]);
});

test("a guest uses the floating support button, and it stays out of checkout", async ({ page }) => {
  const problems = watch(page);
  await page.goto("/");
  const fab = page.getByTestId("support-fab");
  await expect(fab).toBeVisible();
  await fab.click();
  const panel = page.getByRole("dialog", { name: "Customer support" });
  await expect(panel.getByTestId("support-intro")).toContainText("Choose your preferred way to contact us.");
  await expect(panel.getByTestId("option-whatsapp")).toHaveAttribute("href", "https://wa.me/15715041126");
  await expect(panel.getByTestId("option-call")).toHaveAttribute("href", "tel:+15715041126");
  await panel.getByTestId("option-chat").click();
  await panel.getByRole("button", { name: "Start a new conversation" }).click();
  await panel.getByLabel("Your name").fill("Ama Guest");
  await panel.getByLabel("Email").fill(`guest-${stamp}@lazaada.test`);
  await panel.getByLabel("Subject").fill("Do you ship to Kumasi?");
  await panel.getByLabel("Message").fill("I would like to know.");
  await panel.getByRole("button", { name: "Send message" }).click();
  await expect(panel.getByTestId("recovery-code")).toContainText(/reference LZD-SUP-\d{6}, code [A-Z0-9]{8}/);
  await noSidewaysScroll(page);
  if (shots) await page.screenshot({ path: `${shots}/support-widget-phone.png` });

  // the panel can be minimised and comes back on the same conversation
  await panel.getByRole("button", { name: "Minimise support" }).click();
  await expect(panel).toBeHidden();
  await fab.click();
  await expect(page.getByRole("dialog", { name: "Customer support" }).getByText("I would like to know.")).toBeVisible();

  await page.goto("/checkout");
  await expect(page.getByTestId("support-fab")).toHaveCount(0);
  expect(problems).toEqual([]);
});

// Checkout in the cart, Buy Now on a product and "Log in now" on Home sit in a bar fixed to the same corner as the floating buttons.
// Everything is measured from the bottom, so the windows are low: that way each page is long enough to show "Back to top".
for (const [name, size] of [["a phone", { width: 390, height: 844 }], ["a tablet", { width: 768, height: 500 }], ["a small laptop", { width: 1024, height: 500 }], ["a wide screen", { width: 1440, height: 500 }]] as const) {
  test(`the floating buttons never cover a button that a page keeps at the bottom, on ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    const apart = async (pressed: ReturnType<Page["locator"]>[]) => {
      const toTop = page.getByRole("button", { name: "Back to top" });
      // more products load below, so the page may need more than one push before the button for the way back shows
      await expect(async () => { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await expect(toTop).toBeVisible({ timeout: 500 }); }).toPass({ timeout: 10_000 });
      const shown = [page.getByTestId("support-fab"), toTop, ...pressed];
      for (const l of shown) await expect(l).toBeVisible();
      const all = await Promise.all(shown.map(async (l) => (await l.boundingBox())!));
      for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) {
        const overlap = Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
        expect(overlap, JSON.stringify([a, b])).toBe(false);
      }
    };
    if (size.width < 768) {
      await page.goto("/");
      await apart([page.getByRole("link", { name: "Log in now" })]);
    }
    const { items } = (await (await fetch(`${API}/products?limit=20&sort=price_asc`)).json()) as { items: { slug: string; title: string }[] };
    await page.goto(`/p/${items.find((i) => / #\d+$/.test(i.title))!.slug}`);
    await expect(page.getByRole("button", { name: "Buy Now" })).toBeEnabled();
    if (size.width < 1024) await apart([page.getByRole("button", { name: "Add to Cart" }), page.getByRole("button", { name: "Buy Now" })]);
    await page.getByRole("button", { name: "Add to Cart" }).click();
    await expect(page.getByRole("button", { name: "Added ✓" })).toBeVisible();
    await page.goto("/cart");
    const checkout = page.getByRole("link", { name: "Checkout", exact: true });
    await expect(checkout).toBeVisible();
    await apart([checkout]);
    if (shots) await page.screenshot({ path: `${shots}/cart-${size.width}.png` });
  });
}

test("one customer cannot open another's conversation, and support routes refuse non-staff", async ({ page, request }) => {
  // a conversation made by the first member
  await signIn(page, phone, "/support");
  const chat = page.locator("#support-chat");
  await chat.getByRole("button", { name: "Start a new conversation" }).click();
  await chat.getByLabel("Subject").fill(`Private ${stamp}`);
  await chat.getByLabel("Message").fill("Only for me.");
  await chat.getByRole("button", { name: "Send message" }).click();
  await expect(chat.getByTestId("support-reference")).toHaveText(/LZD-SUP-\d{6}/);
  const id = await page.evaluate(async (wanted) => {
    const r = await fetch("/api/v1/support/conversations", { credentials: "include" });
    return ((await r.json()) as { items: { id: string; subject: string }[] }).items.find((c) => c.subject === wanted)!.id;
  }, `Private ${stamp}`);

  // a second member tries it by link
  const other = await page.context().browser()!.newContext();
  const intruder = await other.newPage();
  const phone2 = uniquePhone();
  expect((await fetch(`${API}/auth/signup/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstName: "Yaw", lastName: "Other", phone: phone2, password: PASSWORD }) })).status).toBe(201);
  await signIn(intruder, phone2, `/support?c=${id}`);
  await expect(intruder.locator("#support-chat").getByRole("alert")).toBeVisible();
  await expect(intruder.getByText("Only for me.")).toHaveCount(0);
  // and the member cannot open the staff inbox
  await intruder.goto("/admin/support");
  await expect(intruder.getByRole("heading", { name: "Customer Support Centre" })).toHaveCount(0);
  await other.close();

  expect((await request.get(`${API}/admin/support/overview`)).status()).toBe(401);
  expect((await request.get(`${API}/admin/support/conversations`)).status()).toBe(401);
  expect((await request.get(`${API}/support/conversations/00000000-0000-0000-0000-000000000000`)).status()).toBe(404);
});
