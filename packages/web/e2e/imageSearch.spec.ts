import { createRequire } from "node:module";
import { devices, expect, test } from "@playwright/test";
import { uniquePhone } from "./phone";

// Search by photo with a real photograph, from choosing the file to the product in the cart: the real API, model and database.
const API = "http://localhost:4000/api/v1";
const need = createRequire(new URL("../../api/package.json", import.meta.url));
const sharp = need("sharp") as typeof import("sharp").default;
interface Item { id: string; slug: string; title: string; seller: { name: string } }
const send = async (file: Buffer) => fetch(`${API}/search/image`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(file) });

/** A shop photo that is in the index, as a customer's phone might take it: turned, darker, on a table, 3000 pixels wide. */
let snapshot: Buffer;
let original = "";

test.beforeAll(async () => {
  // each search first reads up to three photos the index does not have, so one search is enough to have some
  expect((await send(await sharp({ create: { width: 200, height: 200, channels: 3, background: "#abc" } }).jpeg().toBuffer())).status).toBe(200);
  const { PrismaClient } = need("@prisma/client") as typeof import("@prisma/client");
  const db = new PrismaClient();
  try {
    original = (await db.photoVector.findFirstOrThrow({ where: { vector: { not: null } }, orderBy: { url: "asc" } })).url;
  } finally {
    await db.$disconnect();
  }
  const photo = await sharp(Buffer.from(await (await fetch(original)).arrayBuffer())).resize(1500).rotate(7, { background: "#8a6f52" }).modulate({ brightness: 0.85 }).toBuffer();
  snapshot = await sharp({ create: { width: 3000, height: 2200, channels: 3, background: "#8a6f52" } }).composite([{ input: photo, left: 650, top: 200 }]).jpeg({ quality: 80 }).toBuffer();
});

for (const [name, device] of Object.entries({ phone: devices["Pixel 7"], desktop: devices["Desktop Chrome"] })) {
  test.describe(name, () => {
    test.use({ viewport: device.viewport, userAgent: device.userAgent, hasTouch: device.hasTouch, isMobile: device.isMobile });

    test("a photo finds the product, which can be opened, saved and put in the cart", async ({ page }) => {
      const phone = uniquePhone();
      expect((await fetch(`${API}/auth/signup/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstName: "Ann", lastName: "Photo", phone, password: "Passw0rd!23" }) })).status).toBe(201);
      await page.goto("/login?next=/account");
      await page.getByLabel("Mobile number or email address").fill(phone);
      await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.getByRole("link", { name: /Image Search/ }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Image search" })).toBeVisible();

      const sent = page.waitForRequest((r) => r.url().endsWith("/search/image"));
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Choose a photo" }).click();
      await (await chooser).setFiles({ name: "table.jpg", mimeType: "image/jpeg", buffer: snapshot });
      expect(Number((await (await sent).allHeaders())["content-length"])).toBeLessThan(600_000); // made smaller in the browser
      await expect(page.getByRole("img", { name: "The photo you are searching with" })).toBeVisible();

      const results = page.getByTestId("image-results");
      await expect(results.getByTestId("product-card").first()).toBeVisible();
      const first = results.getByTestId("product-card").first();
      const slug = (await first.getByRole("link").getAttribute("href"))!.replace("/p/", "");
      const product = (await (await fetch(`${API}/products/${slug}`)).json()) as Item & { images: string[] };
      expect(product.images).toContain(original);
      await expect(first).toContainText("$");
      await expect(first).toContainText(`Sold by ${product.seller.name}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

      await first.getByRole("button", { name: `Save ${product.title} to wishlist`, exact: true }).click();
      await expect(page.getByLabel("1 products saved")).toBeVisible();
      await first.getByRole("button", { name: new RegExp("Add .* to cart", "i") }).click();
      await expect(page.getByLabel("1 items in cart")).toBeVisible();

      // looking at a product and coming back keeps the photo and the results, without sending it again
      let again = 0;
      page.on("request", (r) => { if (r.url().endsWith("/search/image")) again += 1; });
      await first.getByRole("link").click();
      await expect(page.getByRole("heading", { level: 1 })).toContainText(product.title);
      await page.goBack();
      await expect(results.getByTestId("product-card").first()).toBeVisible();
      expect(again).toBe(0);

      await page.getByRole("button", { name: "Remove photo" }).click();
      await expect(results).toHaveCount(0);
      await expect(page.getByRole("img", { name: "The photo you are searching with" })).toHaveCount(0);
    });
  });
}

test("the camera on the home and search pages opens it; a wrong file, a failure and no match each say so", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Search by image" }).click();
  await expect(page).toHaveURL(/\/image-search$/);
  await page.goto("/search");
  await page.getByRole("link", { name: "Search by image" }).click();
  await expect(page).toHaveURL(/\/image-search$/);

  const library = page.getByTestId("photo-library");
  await library.setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(page.getByRole("alert")).toHaveText("Use a JPG, PNG or WebP picture.");
  await library.setInputFiles({ name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a picture") });
  await expect(page.getByRole("alert")).toHaveText("That picture could not be opened. Try another one.");

  await page.route("**/api/v1/search/image", (r) => r.fulfill({ status: 503, json: { error: { code: "BUSY", message: "Many people are searching with photos right now. Try again in a moment." } } }));
  await library.setInputFiles({ name: "table.jpg", mimeType: "image/jpeg", buffer: snapshot });
  await expect(page.getByRole("alert")).toContainText("Try again in a moment.");
  await page.unroute("**/api/v1/search/image");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("image-results")).toBeVisible();

  const noise = await sharp({ create: { width: 500, height: 500, channels: 3, background: "#777", noise: { type: "gaussian", mean: 128, sigma: 70 } } }).png().toBuffer();
  await library.setInputFiles({ name: "noise.png", mimeType: "image/png", buffer: noise });
  await expect(page.getByText("We couldn't find matching products. Try another image.")).toBeVisible();
  await expect(page.getByTestId("image-results")).toHaveCount(0);
});

test("a photo is forgotten when somebody signs out", async ({ page }) => {
  const phone = uniquePhone();
  await fetch(`${API}/auth/signup/phone`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ firstName: "Ann", lastName: "Photo", phone, password: "Passw0rd!23" }) });
  await page.goto("/login?next=/image-search");
  await page.getByLabel("Mobile number or email address").fill(phone);
  await page.getByLabel("Password", { exact: true }).fill("Passw0rd!23");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByTestId("photo-library").setInputFiles({ name: "table.jpg", mimeType: "image/jpeg", buffer: snapshot });
  await expect(page.getByTestId("image-results")).toBeVisible();
  await page.getByRole("link", { name: "Account" }).first().click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Register" })).toBeVisible();
  await page.getByRole("link", { name: /Image Search/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Image search" })).toBeVisible();
  await expect(page.getByRole("img", { name: "The photo you are searching with" })).toHaveCount(0);
});
