import { BASE_CURRENCY, RATE_SCALE, convertMinor, isPlaceholderEmail, minorToDecimalString, type PaymentCharge } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { paymentConfig } from "./config.js";
import { healthFor } from "./registry.js";

/**
 * What a Paystack customer is really charged. The shop prices in US dollars, but Paystack only takes dollars for Kenyan
 * and Nigerian accounts; a Ghanaian one takes cedis. With PAYSTACK_CURRENCY=GHS the order total is converted at the shop's
 * newest stored rate. A wrong rate would charge everybody the wrong amount, so without a recent and believable one
 * Paystack is simply not offered.
 */

/** The daily rate job may miss one run; after that the rate is too old to charge money with. */
export const MAX_RATE_AGE_MS = 36 * 60 * 60_000;
/** Cedis per dollar. Wide on purpose: it catches a typing mistake (1 instead of 12), not a market move. */
const BELIEVABLE: [bigint, bigint] = [(RATE_SCALE * 10n) / 3n, RATE_SCALE * 50n];
/** Paystack's smallest payment per currency, in its smallest unit. */
const MINIMUM = { USD: 200n, GHS: 10n } as const;

export interface PaystackRate {
  currency: "USD" | "GHS";
  /** Units of `currency` per US dollar, scaled by 1e8. */
  rateScaled: bigint;
  rateAt: Date;
}

/** The rate to charge at, or the reason there is none. */
export async function paystackRate(now = new Date()): Promise<{ rate: PaystackRate } | { problem: string }> {
  const health = healthFor("PAYSTACK", now);
  const cfg = paymentConfig().paystack.config;
  if (!health.available || !cfg) return { problem: health.detail };
  if (cfg.currency === BASE_CURRENCY) return { rate: { currency: "USD", rateScaled: RATE_SCALE, rateAt: now } };
  // Read from the ledger itself, not the display cache: this one moves money.
  const row = await prisma.fxRate.findFirst({ where: { base: BASE_CURRENCY, quote: cfg.currency }, orderBy: [{ fetchedAt: "desc" }, { id: "desc" }] });
  if (!row) return { problem: "Paystack charges Ghana cedis, and there is no GHS exchange rate yet. Add one under FX rates." };
  if (now.getTime() - row.fetchedAt.getTime() > MAX_RATE_AGE_MS) return { problem: "Paystack charges Ghana cedis, and the GHS exchange rate is more than 36 hours old. Update it under FX rates." };
  if (row.rateScaled < BELIEVABLE[0] || row.rateScaled > BELIEVABLE[1]) {
    return { problem: `Paystack charges Ghana cedis, and the GHS exchange rate (${minorToDecimalString(row.rateScaled, 8)} per dollar) cannot be right. Correct it under FX rates.` };
  }
  return { rate: { currency: cfg.currency, rateScaled: row.rateScaled, rateAt: row.fetchedAt } };
}

export const chargeOf = (amountMinor: bigint, rate: PaystackRate): bigint => (rate.currency === BASE_CURRENCY ? amountMinor : convertMinor(amountMinor, rate.rateScaled));

/** Everything that would stop this customer paying this amount with Paystack, in words they can act on. Null when nothing does. */
export async function paystackQuote(amountMinor: bigint, email: string): Promise<{ rate: PaystackRate; chargeMinor: bigint } | { problem: string }> {
  const found = await paystackRate();
  if ("problem" in found) return { problem: "Paystack is not available right now. Choose another way to pay." };
  if (isPlaceholderEmail(email)) return { problem: "Paystack needs an email address, and your account only has a phone number. Choose another way to pay." };
  const chargeMinor = chargeOf(amountMinor, found.rate);
  const least = MINIMUM[found.rate.currency];
  if (chargeMinor < least) return { problem: `Paystack cannot take a payment this small (the least is ${found.rate.currency} ${minorToDecimalString(least, 2)}). Choose another way to pay.` };
  return { rate: found.rate, chargeMinor };
}

/** A charge as screens and invoices show it; null when the customer was simply charged dollars. */
export function chargeView(a: { chargeMinor: bigint | null; chargeCurrency: string | null; chargeRateScaled: bigint | null }): PaymentCharge | null {
  if (a.chargeMinor === null || !a.chargeCurrency || a.chargeRateScaled === null || a.chargeCurrency === BASE_CURRENCY) return null;
  return { currency: a.chargeCurrency, amount: minorToDecimalString(a.chargeMinor, 2), rate: minorToDecimalString(a.chargeRateScaled, 8).replace(/0+$/, "").replace(/\.$/, "") };
}
