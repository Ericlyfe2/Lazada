import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import { CURRENCY_CODES, type CurrencyCode } from "@lazaada/shared";

const envFile = [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")].find((p) => existsSync(p));
if (envFile) dotenv.config({ path: envFile, quiet: true }); // never overrides variables already set

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1),
  // Optional: without it nothing is cached and every read goes to Postgres.
  REDIS_URL: z.string().min(1).optional(),
  // Signs the guest-cart cookie. Derived from DATABASE_URL when unset (see load).
  JWT_SECRET: z.string().min(32).optional(),
  // Optional so the shop still serves if it is unset; sign-in then answers 503.
  NEON_AUTH_BASE_URL: z.string().url().optional(),
  // Optional: Facebook Login (managed through this API because Neon Auth has no Facebook provider).
  FACEBOOK_APP_ID: z.string().optional(),
  FACEBOOK_APP_SECRET: z.string().optional(),
  FACEBOOK_GRAPH_URL: z.string().url().default("https://graph.facebook.com"),
  FACEBOOK_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v21.0"),
  // Must match the Facebook app's redirect URI exactly. Derived from the request when unset.
  FACEBOOK_REDIRECT_URI: z.string().url().optional(),
  // Where OAuth returns the browser after this API has set its session cookie.
  WEB_ORIGIN: z.string().url().optional(),
  // Public app origin used for absolute links in admin-issued emails.
  APP_ORIGIN: z.string().url().optional(),
  // Optional welcome email (Resend). Verification and reset mail comes from Neon Auth.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  // Optional: without it rates are only those set in the admin screen or the seed.
  FX_PROVIDER_URL: z.string().url().optional(),
  FX_PROVIDER_KEY: z.string().default(""),
  // The stored currency is US dollars, fixed in code. An old BASE_CURRENCY=GHS in a host's settings is ignored, not an error.
  BASE_CURRENCY: z.string().optional().transform(() => "USD" as const),
  SUPPORTED_CURRENCIES: z
    .string()
    .default("USD,GHS")
    .transform((s) => s.split(",").map((x) => x.trim()))
    .pipe(z.array(z.enum(CURRENCY_CODES)).min(1)),
  // Product photo uploads (Neon Object Storage). The S3_ names are for hosts that reserve the AWS_ ones.
  S3_ENDPOINT: z.string().url().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_REGION: z.string().optional(),
  AWS_ENDPOINT_URL_S3: z.string().url().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_REGION: z.string().optional(),
  S3_BUCKET: z.string().default("product-images"),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),

  // ---- Online payments (all optional; every provider stays disabled until its own variables are set) ----
  // Master switch. Even when true, a provider is only offered when fully configured and verified.
  PAYMENTS_LIVE: z.string().optional(),
  // How long a customer has to approve a wallet prompt before the attempt expires.
  PAYMENT_ATTEMPT_TTL_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
  // MTN Mobile Money Collections (Ghana). The official API is used directly; all three are required.
  MTN_MOMO_SUBSCRIPTION_KEY: z.string().optional(),
  MTN_MOMO_API_USER: z.string().optional(),
  MTN_MOMO_API_KEY: z.string().optional(),
  // sandbox | mtnghana. Sandbox never touches real money.
  MTN_MOMO_TARGET_ENV: z.enum(["sandbox", "mtnghana"]).default("sandbox"),
  MTN_MOMO_BASE_URL: z.string().url().default("https://proxy.momoapi.mtn.com"),
  MTN_MOMO_CALLBACK_URL: z.string().url().optional(),
  // Telecel Cash through an approved aggregator that exposes a documented Ghana collections API.
  TELECEL_API_BASE_URL: z.string().url().optional(),
  TELECEL_API_KEY: z.string().optional(),
  TELECEL_API_SECRET: z.string().optional(),
  TELECEL_WEBHOOK_SECRET: z.string().optional(),
  // Stripe: cards, wallets (Apple Pay / Google Pay) and, once Stripe approves the account, stablecoins (USDC) through
  // Stripe Checkout. The secret key and the webhook signing secret are both required.
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  // "true" offers the crypto option. Only turn it on after Stripe has approved Crypto for the account.
  STRIPE_CRYPTO_ENABLED: z.string().optional(),
  STRIPE_API_BASE_URL: z.string().url().default("https://api.stripe.com"),
  // PayPal: PayPal balance, cards on PayPal's page and, once PayPal approves the account, Pay with Crypto.
  // The client id, the secret and the webhook id are all required.
  PAYPAL_CLIENT_ID: z.string().optional(),
  PAYPAL_CLIENT_SECRET: z.string().optional(),
  PAYPAL_WEBHOOK_ID: z.string().optional(),
  // sandbox | live. Anything but exactly "live" is the sandbox, which never touches real money.
  PAYPAL_ENV: z.string().optional(),
  // "true" offers Pay with Crypto. Only turn it on after PayPal has approved it for the account.
  PAYPAL_CRYPTO_ENABLED: z.string().optional(),
  // Only for tests: where the PayPal API is.
  PAYPAL_API_BASE_URL: z.string().url().optional(),
  // Paystack: cards and mobile money on Paystack's page. sk_test_... never touches real money, sk_live_... does.
  PAYSTACK_SECRET_KEY: z.string().optional(),
  // The webhook signing secret (whsec_...), if one was made in the dashboard. Without it callbacks are checked with the key.
  PAYSTACK_WEBHOOK_SECRET: z.string().optional(),
  // GHS (default) or USD: what the Paystack account can charge. Ghanaian accounts: GHS only.
  PAYSTACK_CURRENCY: z.string().optional(),
  // Only for tests: where the Paystack API is.
  PAYSTACK_API_BASE_URL: z.string().url().optional(),
  // ZazaPay: USDT or USDC on orders of 50 dollars or more. Both are required. There is no test mode.
  ZAZAPAY_API_KEY: z.string().optional(),
  ZAZAPAY_WEBHOOK_SECRET: z.string().optional(),
  // Only for tests: where the ZazaPay API is.
  ZAZAPAY_API_BASE_URL: z.string().url().optional(),
  // Extra lines printed under "Lazaada" on invoices (legal name, address, tax id), separated by "|".
  INVOICE_BUSINESS_DETAILS: z.string().max(500).optional(),
  // Flashcoin (original UTXO network). Never enabled unless the verification gate passes.
  FLASHCOIN_PAYMENTS_ENABLED: z.string().optional(),
  FLASH_API_BASE_URL: z.string().url().optional(),
  FLASH_ADDRESS: z.string().optional(),
  FLASH_PRICE_SOURCE_URL: z.string().url().optional(),
  FLASH_NETWORK: z.string().default("flashcoin-mainnet"),
  FLASH_REQUIRED_CONFIRMATIONS: z.coerce.number().int().min(1).max(1000).default(6),
  // Operator attestation that the configured node is the ORIGINAL Flashcoin Core network, not an
  // EVM/ERC-20 token that happens to share the ticker.
  FLASH_ASSET_ATTESTATION: z.string().optional(),
  // The dedicated Flashcoin node (never the browser, never public). RPC must be https or on a private network.
  FLASH_RPC_URL: z.string().optional(),
  FLASH_RPC_USER: z.string().optional(),
  FLASH_RPC_PASSWORD: z.string().optional(),
  FLASH_P2P_PORT: z.string().optional(),
  FLASH_NODE_HEALTH_INTERVAL: z.string().optional(),
});

export const facebookConfigured = (e: Env): boolean => Boolean(e.FACEBOOK_APP_ID && e.FACEBOOK_APP_SECRET);

export type Env = Omit<z.infer<typeof schema>, "SUPPORTED_CURRENCIES" | "JWT_SECRET"> & {
  SUPPORTED_CURRENCIES: CurrencyCode[];
  JWT_SECRET: string;
};

/** Names of missing or invalid variables (never values). Non-empty only on Vercel; locally we exit. */
export let envProblems: string[] = [];

function load(): Env {
  // An empty value means "not set".
  const parsed = schema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "")));
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors;
    console.error("Invalid environment:", JSON.stringify(fields, null, 2));
    // A crash at import time gives Vercel only an opaque FUNCTION_INVOCATION_FAILED; keep serving a diagnostic instead.
    if (!process.env["VERCEL"]) process.exit(1);
    envProblems = Object.keys(fields);
    return {} as Env;
  }
  const { JWT_SECRET, DATABASE_URL } = parsed.data;
  return { ...parsed.data, JWT_SECRET: JWT_SECRET ?? createHash("sha256").update(`cookie:${DATABASE_URL}`).digest("hex") };
}

export const env: Env = load();
