import { execSync } from "node:child_process";
import { uniquePhone } from "./phone";
import { expect, test, type Browser, type Page } from "@playwright/test";

const stamp = Date.now();
const email = (who: string) => `${who}-${stamp}@lazaada.test`;

async function newUser(browser: Browser, who: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/register");
  await page.getByLabel("First name").fill(who[0]!.toUpperCase() + who.slice(1));
  await page.getByLabel("Last name").fill("Shopper");
  await page.getByLabel("Mobile number").fill(uniquePhone());
  await page.getByLabel("Email").fill(email(who));
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByLabel("Confirm password").fill("Passw0rd!23");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/account/);
  return page;
}

/** The tests run at phone size, where the admin sections sit in a drawer. */
async function openSection(page: Page, name: string) {
  await page.getByRole("button", { name: "Admin menu" }).click();
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name, exact: true }).click();
}

test("a shop is applied for, approved, sells an item and fulfils the order", async ({ browser }) => {
  test.setTimeout(120_000);
  const shop = `E2E Shop ${stamp}`;
  const title = `E2E Shop Item ${stamp}`;

  const seller = await newUser(browser, "seller");
  await seller.getByRole("link", { name: "Sell on Lazaada" }).click();
  await seller.getByLabel("Shop name").fill(shop);
  await seller.getByLabel("City").fill("Austin");
  await seller.getByLabel("Your full name").fill("Ama Mensah");
  await seller.getByLabel("Contact phone").fill("(512) 555-0142");
  await seller.getByLabel("What you sell").fill("Bags");
  await seller.getByRole("button", { name: "Apply" }).click();
  await expect(seller.getByText("waiting for approval")).toBeVisible();

  const admin = await newUser(browser, "boss");
  execSync(`pnpm --workspace-root make-admin ${email("boss")}`);
  await admin.goto("/admin");
  await expect(admin.getByText("Shops waiting")).toBeVisible();
  await openSection(admin, "Sellers");
  // rejected with a reason, corrected, then approved
  admin.once("dialog", (d) => void d.accept("Phone does not answer"));
  await admin.getByLabel(`status of ${shop}`).selectOption("REJECTED");
  await expect(admin.getByLabel(`status of ${shop}`)).toHaveValue("REJECTED");
  await seller.reload();
  await expect(seller.getByRole("status")).toContainText("Phone does not answer");
  await seller.getByLabel("Shop name").fill(shop);
  await seller.getByLabel("City").fill("Austin");
  await seller.getByLabel("Your full name").fill("Ama Mensah");
  await seller.getByLabel("Contact phone").fill("(512) 555-0199");
  await seller.getByLabel("What you sell").fill("Bags");
  await seller.getByRole("button", { name: "Apply" }).click();
  await expect(seller.getByText("waiting for approval")).toBeVisible();
  await admin.reload();
  await admin.getByLabel(`status of ${shop}`).selectOption("APPROVED");
  await expect(admin.getByLabel(`status of ${shop}`)).toHaveValue("APPROVED");

  await seller.reload();
  await seller.getByLabel("New product title").fill(title);
  await seller.getByLabel("New product price in USD").fill("25.00");
  await seller.getByLabel("New product stock").fill("2");
  const photo = "https://storage.example.test/product-images/e2e.png";
  await seller.route("**/api/v1/seller/uploads", (r) =>
    r.fulfill({ status: 201, json: { uploadUrl: `${photo}?sig=1`, publicUrl: photo, headers: { "Content-Type": "image/png" } } }));
  await seller.route("https://storage.example.test/**", (r) =>
    r.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "PUT" } }));
  await seller.getByLabel("Upload a photo").setInputFiles({ name: "item.png", mimeType: "image/png", buffer: Buffer.from("png") });
  await expect(seller.getByLabel("New product photo link")).toHaveValue(photo);
  await seller.getByRole("button", { name: "Add product" }).click();
  await expect(seller.getByRole("button", { name: `Edit stock of ${title}`, exact: true })).toHaveText("2");

  const buyer = await newUser(browser, "shopper");
  await buyer.goto(`/search?q=${encodeURIComponent(title)}`);
  await buyer.getByRole("link", { name: new RegExp(title) }).first().click();
  await buyer.getByRole("button", { name: "Add to Cart" }).click();
  await expect(buyer.getByRole("button", { name: "Added ✓" })).toBeVisible();
  await buyer.goto("/checkout");
  await buyer.getByLabel("Full name").fill("Ama Mensah");
  await buyer.getByLabel("Phone number").fill("(512) 555-0142");
  await buyer.getByRole("button", { name: "Continue", exact: true }).click();
  await buyer.getByLabel("Street address").fill("1 Ring Rd");
  await buyer.getByLabel("City").fill("Austin");
  await buyer.getByLabel("State").selectOption("TX");
  await buyer.getByLabel("ZIP code").fill("78701");
  await buyer.getByRole("button", { name: "Continue", exact: true }).click();
  await buyer.getByRole("button", { name: "Continue to payment" }).click();
  // this journey is about paying the courier on arrival
  await buyer.locator("label").filter({ has: buyer.getByRole("radio", { name: /Pay on delivery/ }) }).click();
  await buyer.getByRole("button", { name: "Review and confirm" }).click();
  await buyer.getByRole("button", { name: "Place order" }).click();
  await expect(buyer.getByText("Order placed!")).toBeVisible();

  await seller.reload();
  await seller.getByRole("tab", { name: "Orders" }).click();
  await seller.getByRole("button", { name: "Mark shipped" }).click();
  await expect(seller.getByRole("button", { name: "Mark delivered" })).toBeVisible();

  await buyer.goto("/orders");
  await buyer.locator("li > button").filter({ hasText: title }).click(); // the order itself: "Buy it again" has buttons with the same name
  const details = buyer.getByRole("dialog", { name: "Order details" });
  await expect(details.getByText(`${shop}: shipped`)).toBeVisible();
  await expect(details.getByText("Pay on delivery · to pay on delivery")).toBeVisible();
  await expect(details.getByRole("button", { name: "Cancel order" })).toHaveCount(0);

  // delivered and paid for, so Lazaada now owes the shop the price less 10%
  await seller.getByRole("button", { name: "Mark delivered" }).click();
  await expect(seller.getByRole("button", { name: "Mark delivered" })).toHaveCount(0);
  await openSection(admin, "Orders");
  admin.once("dialog", (d) => void d.accept(`MOMO-IN-${stamp}`));
  await admin.getByRole("listitem").filter({ hasText: email("shopper") }).getByRole("button", { name: "Mark paid" }).click();
  await expect(admin.getByText(`MOMO-IN-${stamp}`)).toBeVisible();

  await openSection(admin, "Payouts");
  const owed = admin.getByRole("row").filter({ hasText: shop });
  await expect(owed).toContainText("22.50");
  admin.once("dialog", (d) => void d.accept(`MOMO-OUT-${stamp}`));
  await owed.getByRole("button", { name: "Record payout" }).click();
  await expect(admin.getByRole("row").filter({ hasText: `MOMO-OUT-${stamp}` })).toContainText("22.50");

  await openSection(admin, "Finance");
  await expect(admin.getByRole("row").filter({ hasText: shop }).filter({ hasText: "unverified" })).toContainText("2.50 (10%)");

  // a rate typed the way people type it; only this shop's, so other tests keep the platform rate
  await admin.getByRole("button", { name: `Edit commission of ${shop}` }).click();
  await admin.getByLabel(`commission of ${shop}`, { exact: true }).fill("80");
  await admin.keyboard.press("Enter");
  await expect(admin.getByRole("alert")).toContainText("between 0 and 50");
  await admin.getByLabel(`commission of ${shop}`, { exact: true }).fill("12,5 %");
  await admin.keyboard.press("Enter");
  await expect(admin.getByRole("button", { name: `Edit commission of ${shop}` })).toHaveText("12.5");

  await openSection(admin, "Activity");
  await expect(admin.getByRole("row").filter({ hasText: "POST /payouts" }).first()).toContainText("Done");

  await seller.getByRole("tab", { name: "Earnings" }).click();
  await expect(seller.getByText(`MOMO-OUT-${stamp}`)).toBeVisible();

  // the customer sends it back: the admin refunds exactly what is owed, with a reference
  await openSection(admin, "Orders");
  const card = admin.getByRole("listitem").filter({ hasText: email("shopper") }).first();
  await card.getByRole("combobox", { name: `shipment from ${shop}` }).selectOption("RETURNED");
  admin.once("dialog", (d) => void d.accept(`REFUND-${stamp}`));
  await card.getByRole("button", { name: /Record refund of/ }).click();
  await expect(card).toContainText("refunded $");
});
