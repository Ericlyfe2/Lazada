import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ["./tests/globalSetup.ts"],
    env: { NODE_ENV: "test", FLASH_P2P_PROBE: "off", ALLOW_GHS_WALLETS: "true", PAY_ON_DELIVERY: "true", NEON_AUTH_BASE_URL: "http://localhost:9998/neondb/auth" },
  },
});
