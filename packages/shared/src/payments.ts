/**
 * Payment vocabulary shared by the API and the web app.
 *
 * Money is always US-dollar integer minor units (cents). No amount that a provider or a browser sends
 * is trusted: the API re-reads the order total and the provider result.
 */

export const PAYMENT_PROVIDERS = ["MTN_MOMO", "TELECEL_CASH", "FLASH", "STRIPE", "PAYPAL", "PAYSTACK", "USDT_TRC20", "ZAZAPAY"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_ATTEMPT_STATUSES = [
  "CREATED",
  "REQUIRES_ACTION",
  "PENDING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "EXPIRED",
  "UNDER_REVIEW",
  "REORGED",
] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

/** Terminal states end an attempt; a late provider result cannot silently revive one. */
export const TERMINAL_ATTEMPT_STATUSES: readonly PaymentAttemptStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "REORGED"];

/**
 * Valid moves. Anything not listed is refused by the API. SUCCEEDED is not terminal on purpose:
 * a chain reorganisation can move it to UNDER_REVIEW (Flashcoin), never back to PENDING directly.
 */
const TRANSITIONS: Record<PaymentAttemptStatus, readonly PaymentAttemptStatus[]> = {
  CREATED: ["REQUIRES_ACTION", "PENDING", "FAILED", "CANCELLED", "EXPIRED"],
  REQUIRES_ACTION: ["PENDING", "FAILED", "CANCELLED", "EXPIRED"],
  PENDING: ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "UNDER_REVIEW"],
  SUCCEEDED: ["UNDER_REVIEW", "REORGED"],
  FAILED: [],
  CANCELLED: [],
  EXPIRED: [],
  UNDER_REVIEW: ["SUCCEEDED", "FAILED", "EXPIRED", "REORGED"],
  REORGED: [],
};

export function canTransition(from: PaymentAttemptStatus, to: PaymentAttemptStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminalAttempt(status: PaymentAttemptStatus): boolean {
  return status === "FAILED" || status === "CANCELLED" || status === "EXPIRED" || status === "REORGED";
}

/** Online providers settle through a verified attempt; COD and legacy MoMo are recorded by staff. */
export const ONLINE_PROVIDERS: readonly PaymentProvider[] = PAYMENT_PROVIDERS;

/** True for a stored payment method that a provider collects online, so nothing may be sent until it is verified. */
export const isOnlineMethod = (method: string): boolean => (PAYMENT_PROVIDERS as readonly string[]).includes(method);

/** Providers that take the payment on their own web page, so an attempt has an address to send the customer to. */
export const HOSTED_PROVIDERS: readonly PaymentProvider[] = ["STRIPE", "PAYPAL", "PAYSTACK"];
export const isHostedProvider = (provider: string): boolean => (HOSTED_PROVIDERS as readonly string[]).includes(provider);

export const PROVIDER_LABELS: Record<PaymentProvider, string> = {
  MTN_MOMO: "MTN Mobile Money",
  TELECEL_CASH: "Telecel Cash",
  FLASH: "Flashcoin (FLASH)",
  STRIPE: "Card or crypto (Stripe)",
  PAYPAL: "PayPal, card or crypto (PayPal)",
  PAYSTACK: "Card or mobile money (Paystack)",
  USDT_TRC20: "USDT (crypto, TRC-20)",
  ZAZAPAY: "Crypto, USDT or USDC (ZazaPay)",
};

export const METHOD_LABELS: Record<string, string> = {
  MOMO: "Mobile Money (pay on delivery)",
  COD: "Pay on delivery",
  MTN_MOMO: "MTN Mobile Money",
  TELECEL_CASH: "Telecel Cash",
  FLASH: "Flashcoin (FLASH)",
  STRIPE: "Card or crypto (Stripe)",
  PAYPAL: "PayPal, card or crypto (PayPal)",
  PAYSTACK: "Card or mobile money (Paystack)",
  USDT_TRC20: "USDT (TRC-20)",
  ZAZAPAY: "Crypto (ZazaPay)",
};

/** Maps the checkout choice (web-friendly) to the stored method / provider. */
export const CHECKOUT_METHODS = ["cod", "mtn", "telecel", "flash", "card", "crypto", "paypal", "paypal_crypto", "paystack", "usdt", "zazapay"] as const;
export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number];

/** What a Stripe payment page offers. "card" is cards and wallets such as Apple Pay; "crypto" is Stripe's stablecoin option. */
export const STRIPE_METHODS = ["card", "crypto"] as const;
export type StripeMethod = (typeof STRIPE_METHODS)[number];

/** What a PayPal page offers. "paypal" is a PayPal balance or a card; "crypto" is PayPal's Pay with Crypto. */
export const PAYPAL_METHODS = ["paypal", "crypto"] as const;
export type PayPalMethod = (typeof PAYPAL_METHODS)[number];

/** ZazaPay takes nothing under 50 US dollars. In cents. */
export const ZAZAPAY_MIN_MINOR = 5000;

/**
 * The coins and networks offered with ZazaPay. It supports more. TON and Stellar are left out because exchanges there need a
 * memo as well as an address, and ZazaPay gives none.
 */
export const ZAZAPAY_COINS = {
  USDT_TRON: { asset: "USDT", chain: "TRON", network: "Tron (TRC-20)" },
  USDT_BSC: { asset: "USDT", chain: "BSC", network: "BNB Smart Chain (BEP-20)" },
  USDT_ETHEREUM: { asset: "USDT", chain: "ETHEREUM", network: "Ethereum (ERC-20)" },
  USDT_SOLANA: { asset: "USDT", chain: "SOLANA", network: "Solana" },
  USDT_POLYGON: { asset: "USDT", chain: "POLYGON", network: "Polygon" },
  USDC_BASE: { asset: "USDC", chain: "BASE", network: "Base" },
  USDC_SOLANA: { asset: "USDC", chain: "SOLANA", network: "Solana" },
  USDC_ETHEREUM: { asset: "USDC", chain: "ETHEREUM", network: "Ethereum (ERC-20)" },
  USDC_POLYGON: { asset: "USDC", chain: "POLYGON", network: "Polygon" },
  USDC_ARBITRUM: { asset: "USDC", chain: "ARBITRUM", network: "Arbitrum One" },
} as const;
export type ZazapayCoin = keyof typeof ZAZAPAY_COINS;
export const ZAZAPAY_COIN_IDS = Object.keys(ZAZAPAY_COINS) as [ZazapayCoin, ...ZazapayCoin[]];

/** What the customer was really charged, when that was not US dollars. */
export interface PaymentCharge {
  currency: string;
  amount: string;
  /** Units of that currency per US dollar. */
  rate: string;
}

export interface PaymentMethodOption {
  /** What checkout submits. */
  id: CheckoutMethod | "momo";
  provider: PaymentProvider | null;
  label: string;
  description: string;
  /** True when choosing it starts a real provider attempt. */
  online: boolean;
  available: boolean;
  /** Why it cannot be chosen. Never null when `available` is false. */
  disabledReason: string | null;
  /** Set when paying this way is charged in another currency. `rateScaled` is units per US dollar, scaled by 1e8. */
  chargedIn?: { currency: "GHS"; rateScaled: string };
  /** The smallest order, in US cents, this way of paying takes. Checkout leaves it out below that. */
  minAmountMinor?: number;
}

export interface PaymentMethodsPayload {
  /** The platform master switch; false keeps every online provider disabled. */
  live: boolean;
  methods: PaymentMethodOption[];
}

export interface FlashPaymentView {
  network: string;
  address: string;
  /** Exact amount in the smallest unit of the verified network. */
  amountAtomic: string;
  /** US dollars per 1 FLASH as a decimal string. */
  rate: string;
  rateAt: string;
  quoteExpiresAt: string;
  confirmations: number;
  requiredConfirmations: number;
  txid: string | null;
}

/** The USDT (TRC-20) payment panel: where to send, how much, and the on-chain state once a TxID is given. */
export interface UsdtPaymentView {
  /** Merchant receiving address (base58, starts with T). */
  address: string;
  network: string;
  /** Exact USDT to send, as a decimal string (1 USD = 1 USDT). */
  amountUsdt: string;
  /** Same amount in smallest units (6 decimals), as a string. */
  amountUnits: string;
  requiredConfirmations: number;
  /** Confirmations seen on the submitted transaction, or null before one is given. */
  confirmations: number | null;
  /** The transaction hash the buyer submitted, or null until they do. */
  txid: string | null;
  /** A public explorer link for the submitted transaction, or null. */
  explorerUrl: string | null;
}

/** A ZazaPay payment: one address, for one coin on one network, that belongs to this attempt alone. */
export interface ZazapayBalance {
  asset: string;
  available: string;
  /** Set aside for payouts on their way. */
  reserved: string;
}

/** Money ZazaPay sent, or is sending, to the shop's own wallet. */
export interface ZazapayPayout {
  reference: string;
  paymentReference: string | null;
  /** pending, submitted, completed, failed, held or review. */
  status: string;
  gross: string;
  fees: string;
  net: string;
  txHash: string | null;
  createdAt: string | null;
}

export interface ZazapayAccount {
  configured: boolean;
  /** Null when they could not be read; `problems` says why. */
  balances: ZazapayBalance[] | null;
  payouts: ZazapayPayout[] | null;
  problems: string[];
}

export interface ZazapayPaymentView {
  coin: ZazapayCoin;
  asset: string;
  network: string;
  /** Null once the payment is closed, so nobody sends to it. */
  address: string | null;
  /** Coins to send in all, what has arrived and what is left, as decimal strings. */
  amount: string;
  received: string;
  remaining: string;
}

export interface PaymentAttemptView {
  id: string;
  orderId: string;
  provider: PaymentProvider;
  providerLabel: string;
  status: PaymentAttemptStatus;
  /** US-dollar decimal string, copied from the order at initiation. */
  amount: string;
  /** Masked wallet number; never the full number. */
  phoneMasked: string | null;
  instructions: string | null;
  internalReference: string;
  providerReference: string | null;
  expiresAt: string;
  verifiedAt: string | null;
  failure: { code: string; message: string } | null;
  flash: FlashPaymentView | null;
  usdt: UsdtPaymentView | null;
  zazapay: ZazapayPaymentView | null;
  /** Where to send the customer to finish paying on the provider's own page (Stripe, PayPal). Null for wallet prompts. */
  redirectUrl: string | null;
  /** Which Stripe payment page was asked for: a card, or a stablecoin transfer. Null for every other provider. */
  stripeMethod: StripeMethod | null;
  /** Which PayPal page was asked for. Null for every other provider. */
  paypalMethod: PayPalMethod | null;
  /** The amount on the provider's page, when it is not in US dollars. */
  charge: PaymentCharge | null;
}

export interface ProviderHealth {
  provider: PaymentProvider;
  label: string;
  configured: boolean;
  available: boolean;
  /** Why it is unavailable, or the health detail when it is. */
  detail: string;
  checkedAt: string;
}

export interface ProviderStatusReport {
  live: boolean;
  providers: ProviderHealth[];
}

export type FlashRequirementStatus = "PASS" | "FAIL" | "BLOCKED";

export interface FlashRequirement {
  id: string;
  requirement: string;
  status: FlashRequirementStatus;
  evidence: string;
}

export interface FlashcoinVerificationReport {
  asset: string;
  repository: string;
  network: string;
  enabled: boolean;
  summary: string;
  checkedAt: string;
  requirements: FlashRequirement[];
}

/** One real node check, as the admin screen shows it. Fields the node could not supply are absent, never zero. */
export interface FlashNodeHealthView {
  checkedAt: string;
  durationMs: number;
  nodeReached: boolean;
  rpc: { configured: boolean; missing: string[]; ok: boolean; errorKind?: string; message?: string };
  node?: {
    version: number; subversion: string; protocolVersion: number; connections: number; chain: string; blocks: number; headers: number;
    bestBlockHash: string; verificationProgress: number; tipTime: number | null; tipAgeSeconds: number | null; genesisHash: string; genesisMatches: boolean;
  };
  peers?: { count: number; reportedHeights: number[]; subversions: string[] };
  p2p: { tried: number; handshakes: number; refused: number; timedOut: number; wrongNetwork: number; dnsOk: number; dnsTotal: number; reportedHeights: number[]; userAgents: string[] };
  sync: { state: "SYNCED" | "SYNCING" | "STALLED" | "UNKNOWN"; independentSources: number; independentMaxHeight: number | null; heightGap: number | null };
  address: { configured: boolean; formatValid: boolean; kind?: string; reason?: string; nodeSaysMine: boolean | null };
}

/** The Flashcoin panel: the 16-point report plus the latest real node check and the setup problems. */
export interface FlashcoinAdminReport extends FlashcoinVerificationReport {
  node: FlashNodeHealthView | null;
  setup: { rpcMissing: string[]; problems: string[]; p2pPort: number; healthIntervalSeconds: number };
  /** When a node last answered an RPC call; null if it never has. */
  lastNodeReachedAt: string | null;
  failedChecks: string[];
}

/* ------------------------------------------------------------------ *
 * Ghana wallet numbers
 * ------------------------------------------------------------------ */

export interface ProviderPhoneRule {
  /** Mobile prefixes (national, without the leading 0). */
  prefixes: readonly string[];
  label: string;
}

export const PROVIDER_PHONE_RULES: Partial<Record<PaymentProvider, ProviderPhoneRule>> = {
  MTN_MOMO: { prefixes: ["24", "25", "53", "54", "55", "59"], label: "an MTN number (024, 025, 053, 054, 055 or 059)" },
  TELECEL_CASH: { prefixes: ["20", "50"], label: "a Telecel number (020 or 050)" },
};

/**
 * Normalises a Ghana mobile number to `233XXXXXXXXX`. Accepts `0XXXXXXXXX`, `233XXXXXXXXX`,
 * `+233XXXXXXXXX` and spacing/dashes. Returns null for anything else (short codes, other countries).
 */
export function normaliseGhanaPhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, "").replace(/^\+/, "");
  let national: string;
  if (/^0\d{9}$/.test(digits)) national = digits.slice(1);
  else if (/^233\d{9}$/.test(digits)) national = digits.slice(3);
  else return null;
  return `233${national}`;
}

/** `233XXXXXXXXX` -> `0XX XXX XXXX` with the subscriber digits masked. */
export function maskGhanaPhone(normalised: string): string {
  const m = /^233(\d{2})(\d{3})(\d{4})$/.exec(normalised);
  if (!m) return "•••";
  return `0${m[1]} ••• ${m[3]?.slice(-2) ?? "••"}`;
}

/** Validates a number against a provider's prefixes. Returns the normalised form or null. */
export function phoneForProvider(input: string, provider: PaymentProvider): string | null {
  const normalised = normaliseGhanaPhone(input);
  if (!normalised) return null;
  const rule = PROVIDER_PHONE_RULES[provider];
  if (!rule) return null;
  const national = normalised.slice(3);
  return rule.prefixes.some((prefix) => national.startsWith(prefix)) ? normalised : null;
}
