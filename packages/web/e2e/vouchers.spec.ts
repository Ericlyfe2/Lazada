import { createRequire } from "node:module";
import { devices, expect, test, type Page } from "@playwright/test";
import { uniquePhone } from "./phone";

// A voucher from start to finish on the real API and database: the owner creates it, one shopper claims it and pays less with
// it, the next one finds it all claimed, and the totals agree everywhere it is written down.
const API = "http://localhost:4000/api/v1";
const PASSWORD = "Passw0rd!23";
const money = (minor: number) => `$${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
const minorOf = (text: string | null) => Math.round(Number((text ?? "").replace(/[^0-9.]/g, "")) * 100);
/** What a date-and-time box takes, `hours` from now. */
const box = (hours: number) => { const t = new Date(Date.now() + hours * 3_600_000); return new Date(t.getTime() - t.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

interface Person { id: string; phone: string; cookie: string }
interface Item { id: string; title: string; price: { baseMinor: number } }

async function newPerson(firstName: string): Promise<Person> {
  const phone = uniquePhone();
  const res = await fetch(`${API}/auth/signup/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstName, lastName: "Voucher", phone, password: PASSWORD }) });
  expect(res.status).toBe(201);
  const cookie = (res.headers.getSetCookie()[0] ?? "").split(";")[0]!;
  const { id } = (await (await fetch(`${API}/me`, { headers: { cookie } })).json()) as { id: string };
  return { id, phone, cookie };
}

async function superAdmin(id: string) {
  const { PrismaClient } = createRequire(new URL("../../api/package.json", import.meta.url))("@prisma/client") as typeof import("@prisma/client");
  const db = new PrismaClient();
  await db.user.update({ where: { id }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await db.$disconnect();
}

async function setCart(p: Person, item: Item, qty: number) {
  const headers = { cookie: p.cookie, "content-type": "application/json" };
  const cart = (await (await fetch(`${API}/cart`, { headers })).json()) as { groups?: { items: { id: string }[] }[]; items?: { id: string }[] };
  for (const line of cart.items ?? cart.groups?.flatMap((g) => g.items) ?? []) await fetch(`${API}/cart/items/${line.id}`, { method: "DELETE", headers });
  expect((await fetch(`${API}/cart/items`, { method: "POST", headers, body: JSON.stringify({ productId: item.id, qty }) })).ok).toBe(true);
}

async function signIn(page: Page, p: Person, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Mobile number or email address").fill(p.phone);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(next.replace(/[/?]/g, "\\$&")));
}

/** Fills the first two steps, so the page stands on Review. */
async function toReview(page: Page) {
  await page.getByLabel("Full name").fill("Ann Voucher");
  await page.getByLabel("Phone number").fill("(512) 555-0142");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Street address").fill("1 Congress Ave");
  await page.getByLabel("City").fill("Austin");
  await page.getByLabel("State").selectOption("TX");
  await page.getByLabel("ZIP code").fill("78701");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your order" })).toBeVisible();
}

const sizes = { phone: devices["Pixel 7"], desktop: devices["Desktop Chrome"] };
for (const [size, device] of Object.entries(sizes)) {
  test.describe(size, () => {
    test.use({ viewport: device.viewport, userAgent: device.userAgent, hasTouch: device.hasTouch, isMobile: device.isMobile });

    test("the owner creates a voucher, a shopper claims it and pays less, and the next shopper finds it all claimed", async ({ browser }) => {
      test.setTimeout(180_000);
      const name = `Welcome ${size} ${Date.now()}`;
      const [owner, ann, ben] = await Promise.all([newPerson("Olu"), newPerson("Ann"), newPerson("Ben")]);
      await superAdmin(owner.id);
      const { items } = (await (await fetch(`${API}/products?inStock=true&sort=price_asc&limit=40`)).json()) as { items: Item[] };
      // one of the seeded catalogue ("Gel Pen Pack 12 #1000"), whose options all cost the same; other specs add products of their own
      const item = items.find((i) => / #\d+$/.test(i.title))!;
      const discount = Math.min(500, item.price.baseMinor * 2);
      const minimum = item.price.baseMinor * 2;
      const open = async (p: Person, next: string) => {
        const page = await (await browser.newContext()).newPage();
        await signIn(page, p, next);
        return page;
      };

      // the owner: a minimum below the discount is refused beside its box, and nothing is created until every box is right
      const admin = await open(owner, "/admin/vouchers");
      await admin.getByLabel("Name shoppers see").fill(name);
      await admin.getByLabel("Discount in USD").fill((discount / 100).toFixed(2));
      await admin.getByLabel("Minimum order in USD").fill("0.01");
      await admin.getByLabel("Total budget in USD").fill((discount / 100).toFixed(2));
      await admin.getByLabel("Starts").fill(box(-1));
      await admin.getByLabel("Ends", { exact: true }).fill(box(48));
      await admin.getByRole("button", { name: "Create voucher" }).click();
      await expect(admin.getByRole("alert")).toHaveCount(1);
      await admin.getByLabel("Minimum order in USD").fill((minimum / 100).toFixed(2));
      await expect(admin.getByTestId("voucher-terms")).toContainText("The budget covers 1 shopper.");
      await admin.getByRole("button", { name: "Create voucher" }).click();
      await expect(admin.getByRole("status")).toHaveText(`${name} was created.`);
      const row = admin.getByRole("listitem", { name });
      await expect(row).toContainText("Live");
      await expect(row).toContainText("0 of 1");

      // two shoppers see it; one claims it, and it is gone for the other
      const shopper = await open(ann, "/vouchers");
      const other = await open(ben, "/vouchers");
      await expect(other.getByRole("button", { name: `Claim ${name}` })).toBeVisible();
      await shopper.getByRole("button", { name: `Claim ${name}` }).click();
      await expect(shopper.getByRole("list", { name: "Yours", exact: true })).toContainText(name);
      await other.getByRole("button", { name: `Claim ${name}` }).click();
      await expect(other.getByRole("list", { name: "To claim" }).getByRole("listitem").filter({ hasText: name })).toContainText("All claimed");
      await shopper.goto("/account");
      await expect(shopper.getByRole("link", { name: /Vouchers.*1 to use/ })).toBeVisible();

      // too small an order: the voucher is shown with the reason and cannot be picked
      await setCart(ann, item, 1);
      await shopper.goto("/checkout");
      await toReview(shopper);
      const mine = shopper.getByRole("radio", { name: new RegExp(name) });
      await expect(mine).toBeDisabled();
      await expect(shopper.getByTestId("voucher-picker")).toContainText(`For ${money(minimum)} or more of items. Yours come to ${money(item.price.baseMinor)}.`);

      // enough: the discount comes off the total, once
      await setCart(ann, item, 2);
      await shopper.reload();
      await expect(mine).toBeEnabled();
      const before = minorOf(await shopper.getByTestId("checkout-total").textContent());
      await mine.click();
      await expect(shopper.getByTestId("checkout-discount")).toHaveText(`−${money(discount)}`);
      await expect(shopper.getByTestId("checkout-total")).toHaveText(money(before - discount));

      // it survives leaving the page, and being paused in the meantime is said before anything is placed
      await admin.getByRole("button", { name: `Pause ${name}` }).click();
      await expect(row).toContainText("Nobody can claim it or use it at checkout until you resume it.");
      await shopper.reload();
      await expect(shopper.getByTestId("voucher-picker").getByRole("alert")).toBeVisible();
      await expect(shopper.getByTestId("checkout-total")).toHaveText(money(before));
      await admin.getByRole("button", { name: `Resume ${name}` }).click();
      await expect(row).toContainText("All claimed");
      await shopper.reload();
      await expect(shopper.getByTestId("checkout-total")).toHaveText(money(before - discount));

      await shopper.getByRole("button", { name: "Continue to payment" }).click();
      await shopper.locator("label").filter({ has: shopper.getByRole("radio", { name: /Pay on delivery/ }) }).click();
      await shopper.getByRole("button", { name: "Review and confirm" }).click();
      await shopper.getByRole("button", { name: "Place order" }).click();
      await expect(shopper.getByRole("heading", { name: "Order placed!" })).toBeVisible();

      // written down the same everywhere: the shopper's receipt, their voucher, and the owner's count
      await shopper.goto("/vouchers");
      await shopper.getByRole("list", { name: "Used and ended" }).getByRole("link", { name: /Used on order/ }).click();
      await expect(shopper.getByTestId("receipt-discount")).toHaveText(`−${money(discount)}`);
      await expect(shopper.getByTestId("receipt-total")).toHaveText(money(before - discount));
      await admin.reload();
      await expect(row).toContainText("1 of 1");
      await expect(row).toContainText(`1 (${money(discount)})`);
    });
  });
}

test("a visitor sees what can be claimed and is asked to sign in for it", async ({ page }) => {
  const owner = await newPerson("Olu");
  await superAdmin(owner.id);
  const name = `Visitors ${Date.now()}`;
  const made = await fetch(`${API}/admin/vouchers`, { method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: JSON.stringify({ name, discount: "1.00", minOrder: "10.00", budget: "2.00", startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() }) });
  expect(made.status).toBe(201);
  await page.goto("/vouchers");
  await page.getByRole("link", { name: `Sign in to claim ${name}` }).click();
  await expect(page).toHaveURL(/\/login\?next=\/vouchers/);
});
