import { defineConfig, devices } from "@playwright/test";
import { createECDH } from "node:crypto";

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
// PayPal is a local fake too (scripts/fake-paypal.mjs).
const paypalEnv = {
  PAYPAL_CLIENT_ID: "e2e-paypal-client",
  PAYPAL_CLIENT_SECRET: "e2e-paypal-secret",
  PAYPAL_WEBHOOK_ID: "WH-E2E",
  PAYPAL_API_BASE_URL: "http://localhost:9996",
  PAYPAL_CRYPTO_ENABLED: "true",
};
// Paystack is a local fake as well (scripts/fake-paystack.mjs), as a Ghanaian account: it charges cedis.
const paystackEnv = {
  PAYSTACK_SECRET_KEY: "sk_test_e2e_paystack",
  PAYSTACK_API_BASE_URL: "http://localhost:9995",
  PAYSTACK_CURRENCY: "GHS",
};
// USDT reads the public Tron chain through Tronscan; e2e/usdtCheckout.spec.ts runs a local stand-in on this port.
const usdtEnv = {
  USDT_PAYMENTS_ENABLED: "true",
  TRON_RECEIVING_ADDRESS: "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut",
  TRON_RISK_REVIEW: "completed",
  TRON_API_BASE_URL: "http://localhost:9994",
};
// ZazaPay is a local stand-in too: e2e/zazapayCheckout.spec.ts runs it on this port.
const zazapayEnv = {
  ZAZAPAY_API_KEY: "sk_live_test_zazapay",
  ZAZAPAY_WEBHOOK_SECRET: "zaza-test-secret",
  ZAZAPAY_API_BASE_URL: "http://localhost:9993",
};
// A throwaway VAPID pair and cron secret for the Communications page; made fresh for each run, never real keys.
let vapid = createECDH("prime256v1");
for (vapid.generateKeys(); vapid.getPrivateKey().length !== 32; vapid.generateKeys()) vapid = createECDH("prime256v1");
const commsEnv = {
  VAPID_PUBLIC_KEY: vapid.getPublicKey("base64url"), VAPID_PRIVATE_KEY: vapid.getPrivateKey("base64url"),
  VAPID_SUBJECT: "https://lazaada.test", CRON_SECRET: "browser-test-cron-secret",
};
const apiEnv = { ...env, ...stripeEnv, ...paypalEnv, ...paystackEnv, ...usdtEnv, ...zazapayEnv, ...commsEnv, PAY_ON_DELIVERY: "true", RATE_LIMIT_OFF: "1", FLASH_P2P_PROBE: "off", SUPPLIER_CREDENTIAL_KEY: "browser-test-credential-key-0123" };

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: "http://localhost:5173",
    ...devices["Pixel 7"],
    // A returning visitor who has already closed the cookie notice; it would otherwise sit over buttons the tests press.
    // e2e/cookieNotice.spec.ts starts without this and checks the notice itself.
    storageState: { cookies: [], origins: [{ origin: "http://localhost:5173", localStorage: [{ name: "laz.cookie-consent", value: "1" }] }] },
  },
  webServer: [
    { command: "node ../../scripts/fake-neon-auth.mjs", url: `${env.NEON_AUTH_BASE_URL}/.well-known/jwks.json`, reuseExistingServer: true },
    { command: "node ../../scripts/fake-stripe.mjs", url: "http://localhost:9997/health", reuseExistingServer: true, timeout: 30_000 },
    { command: "node ../../scripts/fake-paypal.mjs", url: "http://localhost:9996/health", reuseExistingServer: true, timeout: 30_000 },
    { command: "node ../../scripts/fake-paystack.mjs", url: "http://localhost:9995/health", reuseExistingServer: true, timeout: 30_000 },
    { command: "pnpm --filter @lazaada/api dev", env: apiEnv, url: "http://localhost:4000/health", reuseExistingServer: true, timeout: 60_000 },
    { command: "pnpm --filter @lazaada/web dev", env, url: "http://localhost:5173", reuseExistingServer: true, timeout: 60_000 },
  ],
});
