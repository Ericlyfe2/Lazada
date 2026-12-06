import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:5173", ...devices["Pixel 7"] },
  webServer: [
    { command: "pnpm --filter @lazaada/api dev", url: "http://localhost:4000/health", reuseExistingServer: true, timeout: 60_000 },
    { command: "pnpm --filter @lazaada/web dev", url: "http://localhost:5173", reuseExistingServer: true, timeout: 60_000 },
  ],
});
