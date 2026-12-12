/**
 * Payment configuration, read from the environment on every call.
 *
 * It is intentionally not the frozen boot-time `env` object: tests point the provider clients at a
 * local fake server by setting these variables, and the same code path is then exercised end to end.
 * Values are never logged. Missing names are listed; values never are.
 */

const truthy = (v: string | undefined): boolean => v === "true" || v === "1";

const text = (v: string | undefined): string | null => (v && v.trim().length > 0 ? v.trim() : null);

export interface MtnConfig {
  subscriptionKey: string;
  apiUser: string;
  apiKey: string;
  targetEnv: "sandbox" | "mtnghana";
  baseUrl: string;
  callbackUrl: string | null;
}

export interface TelecelConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  webhookSecret: string;
}

export interface FlashConfig {
  featureFlag: boolean;
  baseUrl: string;
  address: string;
  priceSourceUrl: string;
  network: string;
  requiredConfirmations: number;
  /** The operator confirms this is the original Flashcoin Core (UTXO) network. */
  attested: boolean;
  /** A person completed the written security and liquidity review (FLASH_RISK_REVIEW=completed). */
  reviewed: boolean;
}

export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  baseUrl: string;
  /** Stablecoin payments are offered only when Stripe has approved Crypto for the account and the operator says so. */
  cryptoEnabled: boolean;
  /** True for sk_test_ / rk_test_ keys: no real money moves. */
  testMode: boolean;
}

export interface ProviderConfig<T> {
  config: T | null;
  /** Environment variable NAMES that are missing (never values). */
  missing: string[];
}

export interface PaymentConfig {
  live: boolean;
  /**
   * MTN MoMo and Telecel Cash only move Ghana cedis, but this shop stores and charges US dollars. They stay off unless an
   * operator running a cedi shop sets ALLOW_GHS_WALLETS=true; a dollar amount is never sent to a cedi wallet.
   */
  ghsWallets: boolean;
  attemptTtlMinutes: number;
  mtn: ProviderConfig<MtnConfig>;
  telecel: ProviderConfig<TelecelConfig>;
  flash: ProviderConfig<FlashConfig> & { featureFlag: boolean };
  stripe: ProviderConfig<StripeConfig>;
}

const env = (name: string): string | null => text(process.env[name]);

function gather<T>(names: string[], build: (get: (n: string) => string) => T): ProviderConfig<T> {
  const missing = names.filter((n) => env(n) === null);
  const get = (n: string): string => env(n) ?? "";
  return { config: missing.length === 0 ? build(get) : null, missing };
}

export function paymentConfig(): PaymentConfig {
  const mtn = gather(
    ["MTN_MOMO_SUBSCRIPTION_KEY", "MTN_MOMO_API_USER", "MTN_MOMO_API_KEY"],
    (get) => ({
      subscriptionKey: get("MTN_MOMO_SUBSCRIPTION_KEY"),
      apiUser: get("MTN_MOMO_API_USER"),
      apiKey: get("MTN_MOMO_API_KEY"),
      targetEnv: (process.env["MTN_MOMO_TARGET_ENV"] === "mtnghana" ? "mtnghana" : "sandbox") as "sandbox" | "mtnghana",
      baseUrl: env("MTN_MOMO_BASE_URL") ?? "https://proxy.momoapi.mtn.com",
      callbackUrl: env("MTN_MOMO_CALLBACK_URL"),
    }),
  );

  const telecel = gather(
    ["TELECEL_API_BASE_URL", "TELECEL_API_KEY", "TELECEL_API_SECRET", "TELECEL_WEBHOOK_SECRET"],
    (get) => ({
      baseUrl: get("TELECEL_API_BASE_URL").replace(/\/$/, ""),
      apiKey: get("TELECEL_API_KEY"),
      apiSecret: get("TELECEL_API_SECRET"),
      webhookSecret: get("TELECEL_WEBHOOK_SECRET"),
    }),
  );

  const stripe = gather(["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"], (get) => ({
    secretKey: get("STRIPE_SECRET_KEY"),
    webhookSecret: get("STRIPE_WEBHOOK_SECRET"),
    baseUrl: (env("STRIPE_API_BASE_URL") ?? "https://api.stripe.com").replace(/\/$/, ""),
    cryptoEnabled: truthy(process.env["STRIPE_CRYPTO_ENABLED"]),
    testMode: /^(sk|rk)_test_/.test(get("STRIPE_SECRET_KEY")),
  }));

  const flashFeature = truthy(process.env["FLASHCOIN_PAYMENTS_ENABLED"]);
  const flashBase = gather(
    ["FLASH_API_BASE_URL", "FLASH_ADDRESS", "FLASH_PRICE_SOURCE_URL"],
    (get) => ({
      featureFlag: flashFeature,
      baseUrl: get("FLASH_API_BASE_URL").replace(/\/$/, ""),
      address: get("FLASH_ADDRESS"),
      priceSourceUrl: get("FLASH_PRICE_SOURCE_URL"),
      network: env("FLASH_NETWORK") ?? "flashcoin-mainnet",
      requiredConfirmations: Math.max(1, Number(process.env["FLASH_REQUIRED_CONFIRMATIONS"] ?? "6") || 6),
      attested: process.env["FLASH_ASSET_ATTESTATION"] === "original-flash-coin-utxo",
      reviewed: process.env["FLASH_RISK_REVIEW"] === "completed",
    }),
  );

  const ttl = Number(process.env["PAYMENT_ATTEMPT_TTL_MINUTES"] ?? "15");
  return {
    live: truthy(process.env["PAYMENTS_LIVE"]),
    ghsWallets: truthy(process.env["ALLOW_GHS_WALLETS"]),
    attemptTtlMinutes: Number.isFinite(ttl) && ttl >= 1 && ttl <= 120 ? Math.floor(ttl) : 15,
    mtn,
    telecel,
    stripe,
    flash: { ...flashBase, featureFlag: flashFeature },
  };
}
