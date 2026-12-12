import { defineConfig, devices } from "@playwright/test";

// Tests use an in-memory stand-in, so they never create accounts in the real Neon Auth.
const env = { NEON_AUTH_BASE_URL: "http://localhost:9998/neondb/auth" };
// Spec files run in parallel and sign in dozens of accounts a minute from one address, which the API's per-address
// limits (correctly) refuse. The limits themselves are covered by the API tests, so the browser suite's own API skips them.
// FLASH_P2P_PROBE=off: browser tests must not open sockets to the public Flashcoin network.
// Stripe is a local fake (scripts/fake-stripe.mjs): the real checkout, webhook and ledger code run, no real card is touched.
const stripeEnv = {
  PAYMENTS_LIVE: "true",
  STRIPE_SECRET_KEY: "sk_test_e2e_fake_key",
  STRIPE_WEBHOOK_SECRET: "whsec_e2e_fake_secret",
  STRIPE_API_BASE_URL: "http://localhost:9997",
  STRIPE_CRYPTO_ENABLED: "true",
};
const apiEnv = { ...env, ...stripeEnv, RATE_LIMIT_OFF: "1", FLASH_P2P_PROBE: "off", SUPPLIER_CREDENTIAL_KEY: "browser-test-credential-key-0123" };

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL: "http://localhost:5173", ...devices["Pixel 7"] },
  webServer: [
    { command: "node ../../scripts/fake-neon-auth.mjs", url: `${env.NEON_AUTH_BASE_URL}/.well-known/jwks.json`, reuseExistingServer: true },
    { command: "node ../../scripts/fake-stripe.mjs", url: "http://localhost:9997/health", reuseExistingServer: true, timeout: 30_000 },
    { command: "pnpm --filter @lazaada/api dev", env: apiEnv, url: "http://localhost:4000/health", reuseExistingServer: true, timeout: 60_000 },
    { command: "pnpm --filter @lazaada/web dev", env, url: "http://localhost:5173", reuseExistingServer: true, timeout: 60_000 },
  ],
});
