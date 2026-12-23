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

export interface TronConfig {
  featureFlag: boolean;
  /** Tronscan API base URL. Defaults to the public host. */
  baseUrl: string;
  /** Optional Tronscan API key (TRON-PRO-API-KEY). Null when unauthenticated. Never logged. */
  apiKey: string | null;
  /** Our USDT (TRC-20) receiving address (base58, starts with T). Payments are only credited here. */
  address: string;
  /** The USDT token contract to accept. Defaults to Tron mainnet USDT; override for a testnet dry-run. */
  contract: string;
  network: string;
  requiredConfirmations: number;
  /** A person completed the written custody/liquidity review (TRON_RISK_REVIEW=completed). */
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

export interface PayPalConfig {
  clientId: string;
  clientSecret: string;
  /** The id PayPal gave our webhook; PayPal checks each callback against it. */
  webhookId: string;
  baseUrl: string;
  /** Pay with Crypto is offered only when PayPal has approved it for the account and the operator says so. */
  cryptoEnabled: boolean;
  /** True for the sandbox: no real money moves. */
  testMode: boolean;
}

export interface PaystackConfig {
  secretKey: string;
  /** The webhook signing secret, when one exists. Null means callbacks are signed with the secret key. */
  webhookSecret: string | null;
  /** What the account charges. A Ghanaian account can only charge GHS. */
  currency: "GHS" | "USD";
  baseUrl: string;
  /** True for sk_test_ keys: no real money moves. */
  testMode: boolean;
}

export interface ZazapayConfig {
  /** Server only. There is no test key: every payment is real money. */
  apiKey: string;
  webhookSecret: string;
  baseUrl: string;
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
  /** Offer paying the courier on arrival (PAY_ON_DELIVERY=true). Off by default. */
  payOnDelivery: boolean;
  attemptTtlMinutes: number;
  mtn: ProviderConfig<MtnConfig>;
  telecel: ProviderConfig<TelecelConfig>;
  flash: ProviderConfig<FlashConfig> & { featureFlag: boolean };
  tron: ProviderConfig<TronConfig> & { featureFlag: boolean };
  stripe: ProviderConfig<StripeConfig>;
  paypal: ProviderConfig<PayPalConfig>;
  paystack: ProviderConfig<PaystackConfig>;
  zazapay: ProviderConfig<ZazapayConfig>;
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

  // Anything but exactly "live" is the sandbox, so a typing mistake can never charge real money.
  const paypalLive = env("PAYPAL_ENV") === "live";
  const paypal = gather(["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_WEBHOOK_ID"], (get) => ({
    clientId: get("PAYPAL_CLIENT_ID"),
    clientSecret: get("PAYPAL_CLIENT_SECRET"),
    webhookId: get("PAYPAL_WEBHOOK_ID"),
    baseUrl: (env("PAYPAL_API_BASE_URL") ?? (paypalLive ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com")).replace(/\/$/, ""),
    cryptoEnabled: truthy(process.env["PAYPAL_CRYPTO_ENABLED"]),
    testMode: !paypalLive,
  }));

  const paystackCurrency = (env("PAYSTACK_CURRENCY") ?? "GHS").toUpperCase();
  const paystack = gather<PaystackConfig>(["PAYSTACK_SECRET_KEY"], (get) => ({
    secretKey: get("PAYSTACK_SECRET_KEY"),
    webhookSecret: env("PAYSTACK_WEBHOOK_SECRET"),
    currency: paystackCurrency === "USD" ? "USD" : "GHS",
    baseUrl: (env("PAYSTACK_API_BASE_URL") ?? "https://api.paystack.co").replace(/\/$/, ""),
    // Secret (sk_) or restricted (rk_) key; each has a test and a live variant.
    testMode: /^(sk|rk)_test_/.test(get("PAYSTACK_SECRET_KEY")),
  }));
  // The mistakes that are easy to make: the public key in the secret's place, and a currency we cannot convert to.
  if (paystack.config?.secretKey.startsWith("pk_")) paystack.missing.push("PAYSTACK_SECRET_KEY (this is the public key; use the one that starts with sk_ or rk_)");
  // Paystack signs the older callback header with the secret key, which a restricted key is not: without the
  // signing secret every callback would be refused, so a restricted key needs it.
  if (paystack.config?.secretKey.startsWith("rk_") && !paystack.config.webhookSecret) {
    paystack.missing.push("PAYSTACK_WEBHOOK_SECRET (needed with a restricted rk_ key)");
  }
  if (paystack.config && paystackCurrency !== "USD" && paystackCurrency !== "GHS") paystack.missing.push("PAYSTACK_CURRENCY (GHS or USD)");
  if (paystack.missing.length > 0) paystack.config = null;

  const zazapay = gather<ZazapayConfig>(["ZAZAPAY_API_KEY", "ZAZAPAY_WEBHOOK_SECRET"], (get) => ({
    apiKey: get("ZAZAPAY_API_KEY"),
    webhookSecret: get("ZAZAPAY_WEBHOOK_SECRET"),
    baseUrl: (env("ZAZAPAY_API_BASE_URL") ?? "https://onzazapay.com/api/v1").replace(/\/$/, ""),
  }));
  if (zazapay.config && !zazapay.config.apiKey.startsWith("sk_")) {
    zazapay.missing.push("ZAZAPAY_API_KEY (use the key that starts with sk_)");
    zazapay.config = null;
  }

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

  const tronFeature = truthy(process.env["USDT_PAYMENTS_ENABLED"]);
  const tronBase = gather(["TRON_RECEIVING_ADDRESS"], (get) => ({
    featureFlag: tronFeature,
    baseUrl: (env("TRON_API_BASE_URL") ?? "https://apilist.tronscanapi.com").replace(/\/$/, ""),
    apiKey: env("TRONSCAN_API_KEY"),
    address: get("TRON_RECEIVING_ADDRESS"),
    // Tron mainnet USDT by default; TRON_USDT_CONTRACT overrides it for a testnet dry-run.
    contract: env("TRON_USDT_CONTRACT") ?? "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    network: env("TRON_NETWORK") ?? "tron-mainnet",
    requiredConfirmations: Math.max(1, Number(process.env["TRON_REQUIRED_CONFIRMATIONS"] ?? "19") || 19),
    reviewed: process.env["TRON_RISK_REVIEW"] === "completed",
  }));
  // A USDT address is base58 starting with T; reject a plain mistake (an EVM 0x… address or an empty value) early.
  if (tronBase.config && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(tronBase.config.address)) {
    tronBase.missing.push("TRON_RECEIVING_ADDRESS (must be a base58 Tron address starting with T)");
    tronBase.config = null;
  }

  const ttl = Number(process.env["PAYMENT_ATTEMPT_TTL_MINUTES"] ?? "15");
  return {
    live: truthy(process.env["PAYMENTS_LIVE"]),
    ghsWallets: truthy(process.env["ALLOW_GHS_WALLETS"]),
    payOnDelivery: truthy(process.env["PAY_ON_DELIVERY"]),
    attemptTtlMinutes: Number.isFinite(ttl) && ttl >= 1 && ttl <= 120 ? Math.floor(ttl) : 15,
    mtn,
    telecel,
    stripe,
    paypal,
    paystack,
    zazapay,
    flash: { ...flashBase, featureFlag: flashFeature },
    tron: { ...tronBase, featureFlag: tronFeature },
  };
}
