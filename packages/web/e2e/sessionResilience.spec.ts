import { expect, test, type Page } from "@playwright/test";

// A signed-in person must stay signed in when the server is merely busy or down, and must be signed out
// when the server says they are not signed in.
async function loadWithAnswer(page: Page, status: number) {
  await page.addInitScript(() => localStorage.setItem("hasSession", "1"));
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error: { code: "X", message: "x" } }) }),
  );
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.waitForLoadState("networkidle");
}

for (const status of [429, 500, 503]) {
  test(`a ${status} from /me does not sign the person out`, async ({ page }) => {
    await loadWithAnswer(page, status);
    expect(await page.evaluate(() => localStorage.getItem("hasSession"))).toBe("1");
  });
}

test("a 401 from /me does end the session", async ({ page }) => {
  await loadWithAnswer(page, 401);
  expect(await page.evaluate(() => localStorage.getItem("hasSession"))).toBeNull();
});
