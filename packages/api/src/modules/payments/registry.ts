import { PAYMENT_PROVIDERS, PROVIDER_LABELS, type PaymentProvider, type ProviderHealth, type ProviderStatusReport, type ZazapayAccount } from "@lazaada/shared";
import { paymentConfig, type PaymentConfig } from "./config.js";
import { ProviderError, httpFetch } from "./providers/types.js";
import type { ProviderClient } from "./providers/types.js";
import { createMtnClient } from "./providers/mtn.js";
import { createTelecelClient } from "./providers/telecel.js";
import { createStripeClient } from "./providers/stripe.js";
import { createPayPalClient } from "./providers/paypal.js";
import { createPaystackClient } from "./providers/paystack.js";
import { createFlashClient, flashcoinGate } from "./providers/flash.js";
import { createUsdtClient } from "./providers/usdt.js";
import { ZazapayBlockedError, createZazapayClient } from "./providers/zazapay.js";
import { cachedNodeHealth } from "../flashcoin/service.js";

/** Builds a client only when the provider is actually available. */
export function clientFor(provider: PaymentProvider): ProviderClient | null {
  const cfg = paymentConfig();
  return clientForWith(provider, cfg);
}

function clientForWith(provider: PaymentProvider, cfg: PaymentConfig): ProviderClient | null {
  if (!cfg.live) return null;
  if ((provider === "MTN_MOMO" || provider === "TELECEL_CASH") && !cfg.ghsWallets) return null;
  if (provider === "MTN_MOMO") return cfg.mtn.config ? createMtnClient(cfg.mtn.config, httpFetch) : null;
  if (provider === "TELECEL_CASH") return cfg.telecel.config ? createTelecelClient(cfg.telecel.config, httpFetch) : null;
  if (provider === "STRIPE") return cfg.stripe.config ? createStripeClient(cfg.stripe.config, httpFetch) : null;
  if (provider === "PAYPAL") return cfg.paypal.config ? createPayPalClient(cfg.paypal.config, httpFetch) : null;
  if (provider === "PAYSTACK") return cfg.paystack.config ? createPaystackClient(cfg.paystack.config, httpFetch) : null;
  if (provider === "ZAZAPAY") return cfg.zazapay.config ? createZazapayClient(cfg.zazapay.config, httpFetch) : null;
  if (provider === "USDT_TRC20") {
    const c = cfg.tron.config;
    return c && cfg.tron.featureFlag && c.reviewed ? createUsdtClient(c, httpFetch) : null;
  }
  if (provider === "FLASH") {
    const gate = flashcoinGate(cfg.flash.config ?? emptyFlash(cfg), cfg.live, new Date(), cachedNodeHealth());
    return gate.enabled ? createFlashClient() : null;
  }
  return null;
}

function emptyFlash(cfg: PaymentConfig) {
  return {
    featureFlag: cfg.flash.featureFlag,
    baseUrl: "",
    address: "",
    priceSourceUrl: "",
    network: "flashcoin-mainnet",
    requiredConfirmations: 6,
    attested: false,
    reviewed: false,
  };
}

function detailFor(provider: PaymentProvider, cfg: PaymentConfig, now: Date): ProviderHealth {
  const base = { provider, label: PROVIDER_LABELS[provider], checkedAt: now.toISOString() };
  const off = (reason: string): ProviderHealth => ({ ...base, configured: false, available: false, detail: reason });

  if (!cfg.live) return off("Online payments are switched off (PAYMENTS_LIVE is not true).");
  if ((provider === "MTN_MOMO" || provider === "TELECEL_CASH") && !cfg.ghsWallets) return off("This wallet only moves Ghana cedis; this shop charges US dollars, so it is not offered.");

  if (provider === "MTN_MOMO") {
    if (!cfg.mtn.config) return off(`MTN MoMo is not configured. Missing: ${cfg.mtn.missing.join(", ")}.`);
    return {
      ...base,
      configured: true,
      available: true,
      detail: cfg.mtn.config.targetEnv === "sandbox" ? "Configured for the MTN sandbox (no real money)." : "Configured for MTN production.",
    };
  }

  if (provider === "TELECEL_CASH") {
    if (!cfg.telecel.config) return off(`Telecel Cash needs an approved aggregator. Missing: ${cfg.telecel.missing.join(", ")}.`);
    return { ...base, configured: true, available: true, detail: "Configured through an approved Telecel Cash aggregator." };
  }

  if (provider === "STRIPE") {
    if (!cfg.stripe.config) return off(`Stripe is not configured. Missing: ${cfg.stripe.missing.join(", ")}.`);
    const mode = cfg.stripe.config.testMode ? "test mode (no real money)" : "live mode";
    return {
      ...base,
      configured: true,
      available: true,
      detail: `Stripe is configured in ${mode}. ${cfg.stripe.config.cryptoEnabled ? "Stablecoin (crypto) payments are switched on." : "Stablecoin (crypto) payments are off."}`,
    };
  }

  if (provider === "PAYPAL") {
    if (!cfg.paypal.config) return off(`PayPal is not configured. Missing: ${cfg.paypal.missing.join(", ")}.`);
    const mode = cfg.paypal.config.testMode ? "sandbox (no real money)" : "live mode";
    return {
      ...base,
      configured: true,
      available: true,
      detail: `PayPal is configured in ${mode}. ${cfg.paypal.config.cryptoEnabled ? "Pay with Crypto is switched on." : "Pay with Crypto is off."}`,
    };
  }

  if (provider === "PAYSTACK") {
    const c = cfg.paystack.config;
    if (!c) return off(`Paystack is not configured. Missing: ${cfg.paystack.missing.join(", ")}.`);
    return {
      ...base,
      configured: true,
      available: true,
      detail: `Paystack is configured in ${c.testMode ? "test mode (no real money)" : "live mode"}, charging ${c.currency === "GHS" ? "Ghana cedis (GHS) converted from the dollar price" : "US dollars"}.`,
    };
  }

  if (provider === "USDT_TRC20") {
    if (!cfg.tron.featureFlag) return off("USDT payments are switched off (USDT_PAYMENTS_ENABLED is not true).");
    const c = cfg.tron.config;
    if (!c) return off(`USDT is not configured. Missing: ${cfg.tron.missing.join(", ")}.`);
    if (!c.reviewed) return off("USDT needs a completed custody and liquidity review (TRON_RISK_REVIEW=completed).");
    const masked = `${c.address.slice(0, 6)}…${c.address.slice(-4)}`;
    return { ...base, configured: true, available: true, detail: `USDT (TRC-20) to ${masked}, confirmed on-chain via Tronscan after ${c.requiredConfirmations} confirmations.` };
  }

  if (provider === "ZAZAPAY") {
    if (!cfg.zazapay.config) return off(`ZazaPay is not configured. Missing: ${cfg.zazapay.missing.join(", ")}.`);
    return { ...base, configured: true, available: true, detail: "ZazaPay is configured with real money: USDT or USDC on orders of $50 or more, and for deposits to member wallets. It keeps 1% plus 4 USDT of each payment. Refunds are sent by hand." };
  }

  // Flashcoin: the gate is the source of truth.
  const gate = flashcoinGate(cfg.flash.config ?? emptyFlash(cfg), cfg.live, now, cachedNodeHealth());
  return {
    ...base,
    configured: cfg.flash.config !== null,
    available: gate.enabled,
    detail: gate.report.summary,
  };
}

export function providerHealth(now = new Date()): ProviderHealth[] {
  const cfg = paymentConfig();
  return PAYMENT_PROVIDERS.map((p) => detailFor(p, cfg, now));
}

export function healthFor(provider: PaymentProvider, now = new Date()): ProviderHealth {
  const cfg = paymentConfig();
  return detailFor(provider, cfg, now);
}

export function providerStatusReport(now = new Date()): ProviderStatusReport {
  return { live: paymentConfig().live, providers: providerHealth(now) };
}

export function flashcoinReport(now = new Date()) {
  const cfg = paymentConfig();
  return flashcoinGate(cfg.flash.config ?? emptyFlash(cfg), cfg.live, now, cachedNodeHealth()).report;
}

/** What ZazaPay holds for the shop and has paid out. Each part is read on its own, so a key without one permission still shows the other. */
export async function zazapayAccount(): Promise<ZazapayAccount> {
  const cfg = paymentConfig();
  const client = cfg.live && cfg.zazapay.config ? createZazapayClient(cfg.zazapay.config, httpFetch) : null;
  if (!client) return { configured: false, balances: null, payouts: null, problems: [] };
  const problems: string[] = [];
  let blocked: string | null = null;
  const read = async <T>(what: string, scope: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof ZazapayBlockedError) {
        blocked ??= `ZazaPay's firewall is blocking this shop's server, so crypto payments cannot start. Ask ZazaPay support to allow it${e.ray ? ` and give them this Cloudflare ray ID: ${e.ray}` : ""}.`;
        return null;
      }
      const status = e instanceof ProviderError ? e.status : null;
      problems.push(status === 401 || status === 403 ? `ZazaPay did not let this key read the ${what}. Check that the key is active and has the ${scope} permission.` : `The ${what} could not be read right now.`);
      return null;
    }
  };
  const [balances, payouts] = await Promise.all([read("balances", "wallets:read", () => client.balances()), read("payouts", "payments:read", () => client.payouts())]);
  return { configured: true, balances, payouts, problems: blocked ? [blocked, ...problems] : problems };
}

/** Whether the configured provider can safely be offered right now. */
export function isAvailable(provider: PaymentProvider): boolean {
  return healthFor(provider).available;
}
