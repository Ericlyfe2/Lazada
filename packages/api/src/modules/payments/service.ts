import { takePaidItems } from "../cart/unpaidOrders.js";
import { randomInt, randomUUID } from "node:crypto";
import type { PaymentAttempt as PaymentAttemptModel, Prisma } from "@prisma/client";
import {
  PAYMENT_PROVIDERS,
  PROVIDER_LABELS,
  PROVIDER_PHONE_RULES,
  maskPhone,
  BASE_CURRENCY,
  minorToDecimalString,
  isHostedProvider,
  phoneForProvider,
  type PaymentAttemptStatus,
  type PaymentAttemptView,
  type PaymentMethodsPayload,
  type PaymentMethodOption,
  type PaymentProvider,
  type PayPalMethod,
  type StripeMethod,
  type UsdtPaymentView,
  type ZazapayCoin,
  type ZazapayPaymentView,
  ZAZAPAY_COINS,
  ZAZAPAY_MIN_MINOR,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { dec } from "../catalog/products.js";
import { keptDiscount, keptShipments } from "../orders/due.js";
import { TX_BUDGET } from "../orders/fulfilment.js";
import { paymentConfig } from "./config.js";
import { notifyPaymentConfirmed } from "./notify.js";
import { chargeView, paystackQuote, paystackRate } from "./paystackCharge.js";
import { healthFor, providerHealth, clientFor } from "./registry.js";
import { ProviderError, type ChainExpectation, type ProviderClient, type ProviderResult } from "./providers/types.js";
import { tronscanTxUrl, usdtUnitsForUsdMinor } from "./providers/tron.js";
import { isTronTxHash } from "./providers/tronscan.js";
import { USDT_NETWORK_LABEL, usdtAmount } from "./providers/usdt.js";
import { coinText, coinUnits } from "./providers/zazapay.js";
import type { PaymentInitiateInput } from "@lazaada/shared";

export type AttemptSource = "CUSTOMER" | "PROVIDER" | "SYSTEM" | "ADMIN";

const attemptInclude = { flash: true } as const;
type AttemptRow = Prisma.PaymentAttemptGetPayload<{ include: typeof attemptInclude }>;

const ACTIVE: PaymentAttemptStatus[] = ["CREATED", "REQUIRES_ACTION", "PENDING", "UNDER_REVIEW"];
const TERMINAL: PaymentAttemptStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "REORGED"];

/**
 * Payments a customer may give up on while they are still open: those on a provider's page, and a ZazaPay address. The provider
 * is asked first, and money that still arrives afterwards goes to review.
 */
const canGiveUp = (provider: PaymentProvider): boolean => isHostedProvider(provider) || provider === "ZAZAPAY";

const rateString = (scaled: bigint): string => minorToDecimalString(scaled, 8);

export function toAttemptView(a: AttemptRow): PaymentAttemptView {
  return {
    id: a.id,
    orderId: a.orderId,
    provider: a.provider,
    providerLabel: PROVIDER_LABELS[a.provider],
    status: a.status,
    amount: dec(a.amountMinor),
    phoneMasked: a.phone ? maskPhone(a.phone) : null,
    instructions: a.instructions,
    internalReference: a.internalReference,
    providerReference: a.providerReference,
    expiresAt: a.expiresAt.toISOString(),
    verifiedAt: a.verifiedAt?.toISOString() ?? null,
    failure: a.failureCode ? { code: a.failureCode, message: a.failureMessage ?? "The payment failed" } : null,
    // The payment page address is only useful while the attempt can still be paid.
    redirectUrl: ACTIVE.includes(a.status) ? a.redirectUrl : null,
    stripeMethod: a.provider === "STRIPE" ? stripeMethodOf(a.metadata) : null,
    paypalMethod: a.provider === "PAYPAL" ? paypalMethodOf(a.metadata) : null,
    charge: chargeView(a),
    flash: a.flash
      ? {
          network: a.flash.network,
          address: a.flash.address,
          amountAtomic: a.flash.amountAtomic,
          rate: rateString(a.flash.rateScaled),
          rateAt: a.flash.rateAt.toISOString(),
          quoteExpiresAt: a.flash.quoteExpiresAt.toISOString(),
          confirmations: a.flash.confirmations,
          requiredConfirmations: a.flash.requiredConfirmations,
          txid: a.flash.txid,
        }
      : null,
    usdt: a.provider === "USDT_TRC20" ? usdtView(a) : null,
    zazapay: a.provider === "ZAZAPAY" ? zazapayView(a) : null,
  };
}

/** What a ZazaPay attempt keeps: the coin from the start, the address and amount once ZazaPay gave them. */
interface ZazapayMeta {
  coin: ZazapayCoin;
  address?: string;
  amount?: string;
  received?: string;
}
const zazapayMeta = (metadata: unknown): ZazapayMeta | null => {
  const m = (typeof metadata === "object" && metadata !== null ? metadata : {}) as Partial<ZazapayMeta>;
  return m.coin && m.coin in ZAZAPAY_COINS ? (m as ZazapayMeta) : null;
};

function zazapayView(a: AttemptRow): ZazapayPaymentView | null {
  const m = zazapayMeta(a.metadata);
  if (!m) return null;
  const { asset, network } = ZAZAPAY_COINS[m.coin];
  const amount = coinUnits(m.amount) ?? a.amountMinor * 10_000n;
  const received = coinUnits(m.received) ?? 0n;
  return {
    coin: m.coin,
    asset,
    network,
    address: a.status === "PENDING" ? (m.address ?? null) : null,
    amount: coinText(amount),
    received: coinText(received),
    remaining: coinText(received >= amount ? 0n : amount - received),
  };
}

/** The USDT panel for an attempt: where to send, how much, and the submitted transaction, from current config. */
function usdtView(a: AttemptRow): UsdtPaymentView | null {
  const cfg = paymentConfig().tron.config;
  if (!cfg) return null;
  const units = usdtUnitsOf(a.metadata) ?? usdtUnitsForUsdMinor(a.amountMinor);
  return {
    address: cfg.address,
    network: USDT_NETWORK_LABEL,
    amountUsdt: usdtAmount(units),
    amountUnits: units.toString(),
    requiredConfirmations: cfg.requiredConfirmations,
    confirmations: null,
    txid: a.providerReference,
    explorerUrl: a.providerReference ? tronscanTxUrl(a.providerReference) : null,
  };
}

/** The exact USDT units an attempt asked for. */
function usdtUnitsOf(metadata: unknown): bigint | null {
  const u = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)["usdtUnits"] : null;
  return typeof u === "string" && /^\d+$/.test(u) ? BigInt(u) : null;
}

/** How long one order's exact amount is kept from other orders of the same price. */
const USDT_AMOUNT_HELD_MS = 48 * 60 * 60_000;

/**
 * Picks the amount that identifies this order on the chain: the price plus 0.0001 to 0.0099 USDT. A second attempt on
 * the same order keeps the first one's amount, so money already sent still matches. Call it inside the transaction that
 * creates the attempt, so that two checkouts cannot be handed the same amount.
 */
async function reserveUsdtUnits(tx: Prisma.TransactionClient, orderId: string, amountMinor: bigint): Promise<bigint> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('usdt-amount'))`;
  const rows = await tx.paymentAttempt.findMany({
    where: { provider: "USDT_TRC20", amountMinor, OR: [{ orderId }, { status: { not: "SUCCEEDED" }, createdAt: { gte: new Date(Date.now() - USDT_AMOUNT_HELD_MS) } }] },
    select: { orderId: true, metadata: true },
  });
  const own = rows.find((r) => r.orderId === orderId);
  const kept = own ? usdtUnitsOf(own.metadata) : null;
  if (kept !== null) return kept;
  const held = new Set(rows.map((r) => usdtUnitsOf(r.metadata)?.toString()));
  const base = usdtUnitsForUsdMinor(amountMinor);
  const free = Array.from({ length: 99 }, (_, i) => base + BigInt(i + 1) * 100n).filter((u) => !held.has(u.toString()));
  const picked = free[randomInt(Math.max(free.length, 1))];
  if (picked === undefined) throw new AppError(409, "PROVIDER_UNAVAILABLE", "USDT is busy for this amount right now. Choose another way to pay, or try again later.");
  return picked;
}

function stripeMethodOf(metadata: unknown): StripeMethod {
  const m = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)["stripeMethod"] : null;
  return m === "crypto" ? "crypto" : "card";
}

function paypalMethodOf(metadata: unknown): PayPalMethod {
  const m = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)["paypalMethod"] : null;
  return m === "crypto" ? "crypto" : "paypal";
}

/** Signing in to PayPal, or sending coins from a wallet, takes longer than tapping a phone prompt. Paystack gets the same. */
const PAGE_ATTEMPT_MIN_MINUTES = 60;
/** How long one request has to finish collecting an approved PayPal payment before another may try. */
const CAPTURE_LEASE_MS = 30_000;

/** Buying coins, or moving them out of an exchange, can take hours, and a ZazaPay address stays open. */
const ZAZAPAY_ATTEMPT_MIN_MINUTES = 24 * 60;

/** Stripe refuses a payment page shorter than 30 minutes, so a Stripe attempt always lives at least that long (plus a margin). */
const STRIPE_ATTEMPT_MIN_MINUTES = 35;
/** The Stripe page closes this long before our attempt does, so a payment can never land after we gave up on it. */
const STRIPE_CLOSE_EARLY_MS = 3 * 60_000;

/** What the checkout screen shows for each way to pay. Order: the three online methods, then pay on delivery if the shop offers it. */
export async function listMethods(): Promise<PaymentMethodsPayload> {
  const health = providerHealth();
  const byProvider = new Map(health.map((h) => [h.provider, h]));
  const { ghsWallets: cedis, payOnDelivery } = paymentConfig();
  const online = (provider: PaymentProvider, id: PaymentMethodOption["id"], description: string): PaymentMethodOption => {
    const h = byProvider.get(provider)!;
    return { id, provider, label: h.label, description, online: true, available: h.available, disabledReason: h.available ? null : h.detail };
  };
  return {
    live: paymentConfig().live,
    methods: [
      // Ghana cedi wallets are only offered by a shop that settles in cedis (ALLOW_GHS_WALLETS); this one charges US dollars.
      ...stripeOptions(byProvider.get("STRIPE")!.available),
      ...paypalOptions(byProvider.get("PAYPAL")!.available),
      ...(await paystackOptions()),
      ...(byProvider.get("USDT_TRC20")!.available
        ? [online("USDT_TRC20", "usdt", "Pay with USDT on the Tron (TRC-20) network. You'll get an address to send to, then paste your transaction ID to confirm.")]
        : []),
      ...(byProvider.get("ZAZAPAY")!.available
        ? [{ ...online("ZAZAPAY", "zazapay", "Send USDT or USDC from your crypto wallet or exchange. Priced in US dollars."), label: "Crypto (USDT or USDC)", minAmountMinor: ZAZAPAY_MIN_MINOR }]
        : []),
      ...(cedis ? [online("MTN_MOMO", "mtn", "Approve a prompt on your MTN MoMo phone."), online("TELECEL_CASH", "telecel", "Approve a prompt on your Telecel Cash phone.")] : []),
      online("FLASH", "flash", "Pay from a Flashcoin wallet (available only once the network is verified)."),
      ...(payOnDelivery ? [{ id: "cod" as const, provider: null, label: "Pay on delivery", description: "Pay the courier when your order arrives.", online: false, available: true, disabledReason: null }] : []),
      ...(cedis && payOnDelivery ? [{ id: "momo" as const, provider: null, label: "Mobile money on delivery", description: "Send mobile money to the rider on arrival.", online: false, available: true, disabledReason: null }] : []),
    ],
  };
}

/** Card and crypto are only listed when Stripe is really configured: an unusable button is worse than none. */
function stripeOptions(stripeAvailable: boolean): PaymentMethodOption[] {
  if (!stripeAvailable) return [];
  const cfg = paymentConfig().stripe.config;
  const options: PaymentMethodOption[] = [
    { id: "card", provider: "STRIPE", label: "Credit or debit card", description: "Pay securely by card, Apple Pay or Google Pay on Stripe's payment page.", online: true, available: true, disabledReason: null },
  ];
  if (cfg?.cryptoEnabled) {
    options.push({ id: "crypto", provider: "STRIPE", label: "Crypto (USDC stablecoin)", description: "Pay with a stablecoin such as USDC from your crypto wallet. Priced in US dollars.", online: true, available: true, disabledReason: null });
  }
  return options;
}

/** Paystack also needs a usable exchange rate when it charges cedis: no rate, no option. */
async function paystackOptions(): Promise<PaymentMethodOption[]> {
  const found = await paystackRate();
  if ("problem" in found) return [];
  const cedis = found.rate.currency === "GHS";
  return [
    {
      id: "paystack",
      provider: "PAYSTACK",
      label: "Paystack",
      description: `Pay with Visa, Mastercard or mobile money on Paystack's payment page.${cedis ? " Charged in Ghana cedis." : ""}`,
      online: true,
      available: true,
      disabledReason: null,
      ...(cedis ? { chargedIn: { currency: "GHS" as const, rateScaled: found.rate.rateScaled.toString() } } : {}),
    },
  ];
}

/** The same rule for PayPal: listed only when it really works. */
function paypalOptions(available: boolean): PaymentMethodOption[] {
  if (!available) return [];
  const options: PaymentMethodOption[] = [
    { id: "paypal", provider: "PAYPAL", label: "PayPal", description: "Pay with your PayPal balance, or with Visa and other cards, on PayPal's payment page.", online: true, available: true, disabledReason: null },
  ];
  if (paymentConfig().paypal.config?.cryptoEnabled) {
    options.push({ id: "paypal_crypto", provider: "PAYPAL", label: "Crypto with PayPal", description: "Pay from your crypto wallet with Bitcoin, Ethereum, USDC and more. Priced in US dollars.", online: true, available: true, disabledReason: null });
  }
  return options;
}

async function view(id: string): Promise<PaymentAttemptView> {
  return toAttemptView(await prisma.paymentAttempt.findUniqueOrThrow({ where: { id }, include: attemptInclude }));
}

/** The newest attempt on an order, for the order payload. */
export async function latestAttempt(orderId: string): Promise<PaymentAttemptView | null> {
  const row = await prisma.paymentAttempt.findFirst({ where: { orderId }, orderBy: { createdAt: "desc" }, include: attemptInclude });
  return row ? toAttemptView(row) : null;
}

export async function getAttempt(userId: string, id: string): Promise<PaymentAttemptView> {
  const row = await prisma.paymentAttempt.findFirst({ where: { id, userId }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  return toAttemptView(row);
}

/** Server-side price, ownership and provider availability are checked before anything leaves the API. */
export async function initiatePayment(
  userId: string,
  orderId: string,
  input: PaymentInitiateInput,
  /** The public address of this site, used for the return links of hosted payment pages. */
  origin = "",
): Promise<PaymentAttemptView> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    include: { payment: true, address: { select: { name: true } }, user: { select: { firstName: true, lastName: true, email: true } } },
  });
  if (!order || !order.payment) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  const payment = order.payment;
  if (order.status === "CANCELLED") throw new AppError(409, "ORDER_NOT_PAYABLE", "This order was cancelled, so it can no longer be paid");
  if (payment.status === "PAID") throw new AppError(409, "ALREADY_PAID", "This order is already paid");
  if (payment.status === "REFUNDED" || payment.status === "VOID") {
    throw new AppError(409, "ORDER_NOT_PAYABLE", "This order can no longer be paid online");
  }
  const amountMinor = payment.amountMinor;
  if (amountMinor <= 0n) throw new AppError(409, "ORDER_NOT_PAYABLE", "This order has nothing to pay");

  // Replaying the same click returns the same attempt instead of charging twice.
  const replay = await prisma.paymentAttempt.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: attemptInclude });
  if (replay) {
    if (replay.userId !== userId || replay.orderId !== orderId) {
      throw new AppError(409, "IDEMPOTENCY_CONFLICT", "That idempotency key is already used for another payment");
    }
    return toAttemptView(replay);
  }

  const health = healthFor(input.provider);
  if (!health.available) throw new AppError(409, "PROVIDER_UNAVAILABLE", health.detail, { provider: input.provider });

  const stripeMethod: StripeMethod = input.stripeMethod ?? "card";
  const paypalMethod: PayPalMethod = input.paypalMethod ?? "paypal";
  if (input.provider === "STRIPE" && stripeMethod === "crypto" && !paymentConfig().stripe.config?.cryptoEnabled) {
    throw new AppError(409, "PROVIDER_UNAVAILABLE", "Crypto payments are not available right now. Pay by card instead.", { provider: input.provider });
  }
  if (input.provider === "PAYPAL" && paypalMethod === "crypto" && !paymentConfig().paypal.config?.cryptoEnabled) {
    throw new AppError(409, "PROVIDER_UNAVAILABLE", "Crypto payments are not available right now. Pay with PayPal instead.", { provider: input.provider });
  }

  if (input.provider === "ZAZAPAY" && amountMinor < BigInt(ZAZAPAY_MIN_MINOR)) {
    throw new AppError(409, "PROVIDER_UNAVAILABLE", "Crypto payments start at $50. Choose another way to pay.", { provider: input.provider });
  }

  // Worked out once, here: the attempt keeps this amount and rate whatever the rate does afterwards.
  const quote = input.provider === "PAYSTACK" ? await paystackQuote(amountMinor, order.user.email) : null;
  if (quote && "problem" in quote) throw new AppError(409, "PROVIDER_UNAVAILABLE", quote.problem, { provider: input.provider });

  // Do not start a second charge while one is still live for this order, and never leave two payment pages open at once.
  const hosted = isHostedProvider(input.provider);
  const open = await prisma.paymentAttempt.findMany({ where: { orderId, status: { in: ACTIVE } }, orderBy: { createdAt: "desc" }, include: attemptInclude });
  for (const a of open) {
    const same = a.provider === input.provider;
    const inTime = a.expiresAt.getTime() >= Date.now();
    const busy = (): AppError => new AppError(409, "ATTEMPT_IN_PROGRESS", "A payment for this order is already in progress", { attemptId: a.id });
    if (canGiveUp(a.provider)) {
      if (a.status === "UNDER_REVIEW") throw busy();
      const deposit = a.provider === "ZAZAPAY" ? zazapayMeta(a.metadata) : null;
      // The same address again. One that already holds part of the money is never replaced, however old it is.
      if (same && deposit?.address && deposit.coin === input.coin && (inTime || (coinUnits(deposit.received) ?? 0n) > 0n)) return toAttemptView(a);
      const samePage = a.provider === "STRIPE" ? stripeMethodOf(a.metadata) === stripeMethod : a.provider === "PAYPAL" ? paypalMethodOf(a.metadata) === paypalMethod : true;
      // Back to checkout with a payment page still open: hand the same page back rather than make a second one.
      if (same && samePage && inTime && a.redirectUrl && !a.captureStartedAt) return toAttemptView(a);
      // A Stripe page closes before our attempt does, so one that ran out of time can no longer be paid.
      if (a.provider === "STRIPE" && !inTime) {
        await expireAttempt(a.id);
        continue;
      }
      // They chose another way to pay. Close the old page first so only one can ever be paid.
      if (await closeHostedPage(a)) {
        const now = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: a.id }, select: { status: true } });
        if (now.status === "SUCCEEDED" || ACTIVE.includes(now.status)) {
          throw new AppError(409, "ATTEMPT_IN_PROGRESS", "That payment just changed. Check your order, then try again if it is not paid.", { attemptId: a.id });
        }
      }
      continue;
    }
    if (a.provider === "USDT_TRC20") {
      // Back to the same USDT payment: the same address and exact amount again.
      if (same && a.status === "PENDING" && inTime) return toAttemptView(a);
      // Another way to pay, and no transaction was ever given: close this one. The order keeps its exact USDT amount if they return to it.
      if (!same && a.status !== "UNDER_REVIEW" && !a.providerReference) {
        await prisma.$transaction(async (tx) => moveAttempt(tx, a, "CANCELLED", "CUSTOMER", { replacedBy: input.provider }), TX_BUDGET);
        continue;
      }
    }
    if (!same && !canGiveUp(input.provider)) continue;
    if (a.status === "UNDER_REVIEW" || inTime) throw busy();
    await expireAttempt(a.id);
  }

  let phone: string | null = null;
  if (input.provider === "MTN_MOMO" || input.provider === "TELECEL_CASH") {
    const normalised = input.phone ? phoneForProvider(input.phone, input.provider) : null;
    if (!normalised) {
      throw new AppError(400, "INVALID_PHONE", `Enter ${PROVIDER_PHONE_RULES[input.provider]?.label ?? "a valid mobile money number"}`);
    }
    phone = normalised;
  }

  const now = new Date();
  const minMinutes = input.provider === "STRIPE" ? STRIPE_ATTEMPT_MIN_MINUTES : input.provider === "ZAZAPAY" ? ZAZAPAY_ATTEMPT_MIN_MINUTES : hosted || input.provider === "USDT_TRC20" ? PAGE_ATTEMPT_MIN_MINUTES : 0;
  const ttlMinutes = Math.max(paymentConfig().attemptTtlMinutes, minMinutes);
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
  const internalReference = `PAY-${randomUUID()}`;

  let attempt: AttemptRow;
  let usdtUnits: bigint | null = null;
  try {
    attempt = await prisma.$transaction(async (tx) => {
      if (input.provider === "USDT_TRC20") usdtUnits = await reserveUsdtUnits(tx, orderId, amountMinor);
      return tx.paymentAttempt.create({
      data: {
        orderId,
        userId,
        provider: input.provider,
        amountMinor,
        phone,
        internalReference,
        idempotencyKey: input.idempotencyKey,
        expiresAt,
        ...(input.provider === "STRIPE" ? { metadata: { stripeMethod } } : {}),
        ...(input.provider === "PAYPAL" ? { metadata: { paypalMethod } } : {}),
        ...(input.provider === "ZAZAPAY" && input.coin ? { metadata: { coin: input.coin } } : {}),
        ...(quote ? { chargeMinor: quote.chargeMinor, chargeCurrency: quote.rate.currency, chargeRateScaled: quote.rate.rateScaled } : {}),
        ...(usdtUnits !== null ? { metadata: { usdtUnits: String(usdtUnits) } } : {}),
      },
      include: attemptInclude,
      });
    }, TX_BUDGET);
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") {
      const raced = await prisma.paymentAttempt.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: attemptInclude });
      if (raced && raced.userId === userId && raced.orderId === orderId) return toAttemptView(raced);
      throw new AppError(409, "IDEMPOTENCY_CONFLICT", "That idempotency key is already used for another payment");
    }
    throw e;
  }

  const client = clientFor(input.provider);
  if (!client) {
    await failAttempt(attempt.id, "PROVIDER_UNAVAILABLE", "The payment provider became unavailable");
    throw new AppError(409, "PROVIDER_UNAVAILABLE", "The payment provider is no longer available", { attemptId: attempt.id });
  }

  const referenceId = randomUUID();
  try {
    const result = await client.requestToPay({
      referenceId,
      internalReference,
      amountMinor,
      phone: phone ?? "",
      description: `Lazaada order ${orderId.slice(0, 8)}`,
      ...(usdtUnits !== null ? { usdtUnits } : {}),
      ...(input.coin ? { coin: input.coin } : {}),
      ...(quote ? { charge: { amountMinor: quote.chargeMinor, currency: quote.rate.currency } } : {}),
      ...(hosted
        ? {
            hosted: {
              method: input.provider === "PAYPAL" ? paypalMethod : stripeMethod,
              customer: customerName(order.user, order.address?.name),
              email: order.user.email,
              attemptId: attempt.id,
              orderId,
              expiresAt: new Date(expiresAt.getTime() - STRIPE_CLOSE_EARLY_MS),
              successUrl: `${origin}/pay/return?attempt=${attempt.id}`,
              cancelUrl: `${origin}/pay/return?attempt=${attempt.id}&cancelled=1`,
            },
          }
        : {}),
    });
    await acceptInitiation(attempt.id, result);
  } catch (e) {
    const pe = e instanceof ProviderError ? e : new ProviderError("PROVIDER_ERROR", e instanceof Error ? e.message : "The provider could not start the payment");
    if (pe.unconfirmed && !hosted) {
      // No answer is not a refusal: the prompt may already be on the customer's phone. Keep the attempt open under the
      // reference we sent so a status check settles it, and never let the customer start a second charge meanwhile.
      await acceptInitiation(attempt.id, {
        status: "PENDING",
        providerReference: referenceId,
        failure: null,
        instructions: "We could not confirm the request yet. If a prompt arrives on your phone, approve it; we will confirm the payment automatically.",
        detail: { unconfirmed: true, code: pe.code },
      });
      return view(attempt.id);
    }
    await failAttempt(attempt.id, pe.code, pe.message);
    throw new AppError(502, "PROVIDER_ERROR", pe.message, { attemptId: attempt.id, code: pe.code });
  }

  return view(attempt.id);
}

/** A given name and a surname, which PayPal needs for crypto. The account's name if it has both, else the delivery name. */
function customerName(user: { firstName: string | null; lastName: string | null }, recipient: string | undefined): { givenName: string; surname: string } {
  const cut = (v: string): string => v.slice(0, 140);
  const first = user.firstName?.trim();
  const last = user.lastName?.trim();
  if (first && last) return { givenName: cut(first), surname: cut(last) };
  const words = (recipient?.trim() || first || last || "Customer").split(/\s+/);
  // Someone with one name: PayPal refuses an empty surname, so the one name fills both.
  return { givenName: cut(words[0] ?? "Customer"), surname: cut(words.slice(1).join(" ") || (words[0] ?? "Customer")) };
}

/** Records the provider's acceptance and moves the payment record onto the online provider. */
async function acceptInitiation(attemptId: string, result: ProviderResult): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId} FOR UPDATE`;
    const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    const moved = await tx.paymentAttempt.updateMany({
      where: { id: attemptId, status: "CREATED" },
      data: { status: "PENDING", providerReference: result.providerReference, instructions: result.instructions, redirectUrl: result.redirectUrl ?? null,
        ...(result.deposit ? { metadata: { ...zazapayMeta(a.metadata), ...result.deposit, received: result.received ?? "0.00" } } : {}) },
    });
    if (moved.count === 0) return;
    await tx.paymentAttemptEvent.create({ data: { attemptId, status: "PENDING", source: "PROVIDER", detail: { ...(result.detail ?? {}) } as Prisma.InputJsonValue } });
    // The order payment now points at the provider that is collecting it; it stays PENDING until verified.
    await tx.payment.updateMany({
      where: { orderId: a.orderId, status: "PENDING" },
      data: { method: a.provider, provider: a.provider, providerReference: result.providerReference ?? null },
    });
  }, TX_BUDGET);
}

async function expireAttempt(attemptId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    await moveAttempt(tx, a, "EXPIRED", "SYSTEM", { expired: true });
  }, TX_BUDGET);
}

async function failAttempt(attemptId: string, code: string, message: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (TERMINAL.includes(a.status)) return;
    await moveAttempt(tx, a, "FAILED", "PROVIDER", { failure: { code, message } }, { code, message });
  }, TX_BUDGET);
}

/**
 * Closes a Stripe payment page that has not been paid. Returns true when the attempt ended up in some other state
 * than cancelled (it was paid or had already expired), so the caller does not cancel it on top of that.
 */
async function closeStripePage(attemptId: string): Promise<boolean> {
  const row = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId }, include: attemptInclude });
  if (!row.providerReference) {
    await prisma.$transaction(async (tx) => moveAttempt(tx, row, "CANCELLED", "CUSTOMER", { cancelledBy: "customer" }), TX_BUDGET);
    return false;
  }
  const client = clientFor("STRIPE");
  if (!client?.cancel) throw new AppError(503, "PROVIDER_UNAVAILABLE", "Payments are unavailable right now; try again shortly");
  try {
    await client.cancel(row.providerReference);
  } catch {
    // Stripe would not close it. Usually because it was just paid or had already expired: read the truth and apply it.
    await requeryAndApply(row, "PROVIDER");
    const now = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (now.status === "SUCCEEDED" || now.status === "UNDER_REVIEW") return true;
    if (!ACTIVE.includes(now.status)) return true;
    throw new AppError(409, "PAYMENT_IN_FLIGHT", "That payment could not be cancelled. Wait a moment and check it again.");
  }
  const fresh = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
  await prisma.$transaction(async (tx) => moveAttempt(tx, fresh, "CANCELLED", "CUSTOMER", { cancelledBy: "customer", stripePageClosed: true }), TX_BUDGET);
  return false;
}

/**
 * Gives up on a PayPal, Paystack or ZazaPay payment that has not been paid. Same answer as `closeStripePage`: true when the attempt
 * ended in some other state than cancelled.
 *
 * None has a call to close its page or address. For a PayPal wallet or card payment that does not matter: approving it takes
 * nothing until we capture, and we never capture a cancelled attempt. PayPal crypto, Paystack and ZazaPay collect by themselves, so
 * the provider must be asked first, and money that still arrives afterwards goes to review.
 */
async function giveUpPage(attemptId: string): Promise<boolean> {
  const row = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId }, include: attemptInclude });
  const inFlight = (): AppError =>
    new AppError(409, "PAYMENT_IN_FLIGHT", row.provider === "ZAZAPAY" ? "Part of this payment has arrived. Send the rest to the same address, or contact us for help." : "This payment is being taken right now. Wait a moment and check it again.");
  if (row.providerReference) {
    let now: ProviderResult | null = null;
    try {
      now = (await clientFor(row.provider)?.status(row.providerReference)) ?? null;
    } catch {
      now = null;
    }
    if (!now && (row.provider !== "PAYPAL" || paypalMethodOf(row.metadata) === "crypto")) {
      throw new AppError(503, "PROVIDER_UNAVAILABLE", "We could not check whether this payment was made. Try again shortly.");
    }
    if (now && (now.status !== "PENDING" || now.inFlight)) {
      await applyProviderResult(attemptId, now, "PROVIDER");
      if (now.status === "PENDING") throw inFlight();
      return true;
    }
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId} FOR UPDATE`;
    const fresh = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (!ACTIVE.includes(fresh.status) || fresh.status === "UNDER_REVIEW") return true;
    if (fresh.captureStartedAt) throw inFlight();
    await moveAttempt(tx, fresh, "CANCELLED", "CUSTOMER", { cancelledBy: "customer" });
    return false;
  }, TX_BUDGET);
}

const closeHostedPage = (a: { id: string; provider: PaymentProvider }): Promise<boolean> =>
  a.provider === "STRIPE" ? closeStripePage(a.id) : giveUpPage(a.id);

/**
 * Decides, under a lock, whether an approved payment may really be collected, and marks it as being collected.
 * Nothing is taken for an attempt that was closed, an order that changed or was cancelled, or an order another payment
 * has already covered.
 */
async function claimCapture(attemptId: string): Promise<"mine" | "busy" | "refused"> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId} FOR UPDATE`;
    const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (!ACTIVE.includes(a.status) || a.status === "UNDER_REVIEW") return "refused";
    if (a.captureStartedAt && Date.now() - a.captureStartedAt.getTime() < CAPTURE_LEASE_MS) return "busy";
    await tx.$queryRaw`SELECT order_id FROM payments WHERE order_id = ${a.orderId} FOR UPDATE`;
    const order = await tx.order.findUniqueOrThrow({ where: { id: a.orderId }, include: { payment: true } });
    const elsewhere = await tx.paymentAttempt.count({
      where: { orderId: a.orderId, id: { not: a.id }, OR: [{ status: { in: ["SUCCEEDED", "UNDER_REVIEW"] } }, { status: { in: ACTIVE }, captureStartedAt: { not: null } }] },
    });
    if (order.status === "CANCELLED" || order.payment?.status !== "PENDING" || order.payment.amountMinor !== a.amountMinor || elsewhere > 0) {
      await moveAttempt(tx, a, "CANCELLED", "SYSTEM", { notCaptured: true, due: order.payment?.amountMinor.toString() ?? null, paymentStatus: order.payment?.status ?? null, elsewhere }, {
        code: "ORDER_CHANGED",
        message: "Your order changed before this payment was taken, so you were not charged. Check your order, then pay again if it is still unpaid.",
      });
      return "refused";
    }
    await tx.paymentAttempt.update({ where: { id: attemptId }, data: { captureStartedAt: new Date() } });
    return "mine";
  }, TX_BUDGET);
}

async function chainExpectation(attemptId: string): Promise<ChainExpectation | undefined> {
  const a = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId }, select: { amountMinor: true, metadata: true, order: { select: { placedAt: true } } } });
  const units = usdtUnitsOf(a.metadata);
  return units === null ? undefined : { units, amountMinor: a.amountMinor, notBefore: a.order.placedAt };
}

/**
 * Asks the provider about an attempt and, when the customer has approved but the provider is waiting for us, collects
 * the money. `busy` means the answer is not known yet: another
 * request is collecting it at this moment, or the provider asked us to slow down.
 */
async function askProvider(client: ProviderClient, attemptId: string, reference: string): Promise<{ result: ProviderResult; busy: boolean }> {
  const result = await client.status(reference, client.provider === "USDT_TRC20" ? await chainExpectation(attemptId) : undefined);
  if (!result.readyToCapture || !client.capture) return { result, busy: result.unsure ?? false };
  const claim = await claimCapture(attemptId);
  if (claim === "busy") return { result: { ...result, inFlight: true }, busy: true };
  if (claim === "refused") return { result, busy: false };
  const release = (): Promise<unknown> => prisma.paymentAttempt.updateMany({ where: { id: attemptId }, data: { captureStartedAt: null } });
  try {
    const taken = await client.capture(reference);
    if (taken.status === "PENDING" && !taken.inFlight) await release();
    return { result: taken, busy: false };
  } catch (e) {
    // A plain refusal took nothing. No answer, or a server error, leaves it unknown: keep the mark, and the next check
    // repeats the same request, which PayPal answers without charging twice.
    if (e instanceof ProviderError && e.status !== null && e.status < 500) await release();
    throw e;
  }
}

/** For a verified callback: ask the provider, apply what it says. The callback's own content is never used. */
export async function syncAttempt(attempt: { id: string; provider: PaymentProvider; providerReference: string }): Promise<{ status: ProviderResult["status"]; busy: boolean }> {
  const client = clientFor(attempt.provider);
  if (!client) throw new ProviderError("PROVIDER_UNAVAILABLE", "The provider is not configured", true);
  const { result, busy } = await askProvider(client, attempt.id, attempt.providerReference);
  await applyProviderResult(attempt.id, result, "PROVIDER");
  return { status: result.status, busy };
}

/** Re-reads the provider (never trusts a callback body) and applies the result atomically. */
export async function refreshAttempt(userId: string, attemptId: string): Promise<PaymentAttemptView> {
  const row = await prisma.paymentAttempt.findFirst({ where: { id: attemptId, userId }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  return requeryAndApply(row, "PROVIDER");
}

/**
 * Admin reconciliation: same re-read, no ownership filter, audited by the admin middleware.
 * Unlike a customer refresh it always re-queries, even for a terminal attempt, because money can
 * arrive after we marked one expired or cancelled; the result can only move it to review.
 */
export async function reconcileAttempt(attemptId: string): Promise<PaymentAttemptView> {
  const row = await prisma.paymentAttempt.findUnique({ where: { id: attemptId }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  return requeryAndApply(row, "ADMIN", true);
}

async function requeryAndApply(row: AttemptRow, source: AttemptSource, force = false): Promise<PaymentAttemptView> {
  if (!force && TERMINAL.includes(row.status) && row.status !== "SUCCEEDED") return toAttemptView(row);
  if (!row.providerReference) return toAttemptView(row);
  const client = clientFor(row.provider);
  if (!client) throw new AppError(503, "PROVIDER_UNAVAILABLE", healthFor(row.provider).detail);
  let result: ProviderResult;
  try {
    ({ result } = await askProvider(client, row.id, row.providerReference));
  } catch (e) {
    // Only a real 4xx answer is a refusal; an unreadable 2xx body or a 5xx is the provider's fault, so it is a gateway error.
    if (e instanceof ProviderError) throw new AppError(e.status && e.status >= 400 && e.status < 500 ? 409 : 502, "PROVIDER_ERROR", e.message);
    throw new AppError(502, "PROVIDER_ERROR", "The provider could not be reached");
  }
  await applyProviderResult(row.id, result, source);
  return view(row.id);
}

/**
 * Attach the buyer's on-chain transaction hash to a pending USDT attempt and verify it at once. The hash is a
 * public reference to a payment they have already made — never a key or secret. Re-submitting a different hash
 * while the attempt is still open is allowed (e.g. they pasted the wrong one first).
 */
export async function submitUsdtTxid(userId: string, attemptId: string, txid: string): Promise<PaymentAttemptView> {
  const row = await prisma.paymentAttempt.findFirst({ where: { id: attemptId, userId }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  if (row.provider !== "USDT_TRC20") throw new AppError(409, "WRONG_PROVIDER", "This payment is not a USDT payment");
  const hash = txid.trim().toLowerCase();
  if (!isTronTxHash(hash)) throw new AppError(400, "INVALID_TXID", "That is not a valid Tron transaction ID (64 hexadecimal characters).");
  if (row.status === "SUCCEEDED") return toAttemptView(row);
  if (TERMINAL.includes(row.status)) throw new AppError(409, "ATTEMPT_CLOSED", "This payment can no longer be updated; start a new one from your order.");

  const used = await prisma.paymentAttempt.count({ where: { provider: "USDT_TRC20", providerReference: hash, status: { in: ["SUCCEEDED", "REORGED"] }, id: { not: attemptId } } });
  if (used > 0) throw new AppError(409, "TXID_USED", "That transaction has already paid for an order. Paste the transaction ID of your payment for this one.");

  await prisma.paymentAttempt.update({ where: { id: attemptId }, data: { providerReference: hash } });
  const updated = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId }, include: attemptInclude });
  return requeryAndApply(updated, "CUSTOMER");
}

export async function cancelAttempt(userId: string, attemptId: string): Promise<PaymentAttemptView> {
  const row = await prisma.paymentAttempt.findFirst({ where: { id: attemptId, userId }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  if (row.status === "PENDING" && !canGiveUp(row.provider)) {
    throw new AppError(409, "PAYMENT_IN_FLIGHT", "A prompt is already with your provider; wait for it to finish");
  }
  if (!ACTIVE.includes(row.status)) return toAttemptView(row);
  // The provider may already hold this money. Only a person can decide what happens to it.
  if (row.status === "UNDER_REVIEW") return toAttemptView(row);
  // A hosted page can be given up on, but only if it has not been paid. Ask the provider first; if it was paid in the
  // meantime, that wins and the attempt settles instead of being cancelled.
  if (canGiveUp(row.provider)) {
    await closeHostedPage(row);
    return view(attemptId);
  }
  await prisma.$transaction(async (tx) => {
    const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    await moveAttempt(tx, a, "CANCELLED", "CUSTOMER", { cancelledBy: "customer" });
  }, TX_BUDGET);
  return view(attemptId);
}

/**
 * Applies one provider result. The payment row only becomes PAID from PENDING in a guarded
 * `updateMany`, which is what makes a duplicate callback or a double poll harmless: exactly one
 * caller sees `count === 1` and writes the ledger.
 */
export async function applyProviderResult(attemptId: string, result: ProviderResult, source: AttemptSource): Promise<void> {
  // set only by the call that actually turned the payment PAID, so the customer is told exactly once
  let newlyPaid: string | null = null;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId} FOR UPDATE`;
    const a = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      include: { order: { include: { shipments: true, items: true } } },
    });
    const now = new Date();
    const zaza = result.received !== undefined ? zazapayMeta(a.metadata) : null;
    if (zaza && zaza.received !== result.received) {
      await tx.paymentAttempt.update({ where: { id: attemptId }, data: { metadata: { ...zaza, received: result.received } as Prisma.InputJsonValue } });
    }

    if (result.status === "SUCCEEDED") {
      // One transfer pays for one order, whoever quotes it and however often.
      const reference = result.providerReference ?? a.providerReference;
      if (a.provider === "USDT_TRC20" && a.status !== "SUCCEEDED" && reference) {
        const used = await tx.paymentAttempt.count({ where: { provider: "USDT_TRC20", providerReference: reference, status: { in: ["SUCCEEDED", "REORGED"] }, id: { not: a.id } } });
        if (used > 0) {
          await moveAttempt(tx, a, "UNDER_REVIEW", source, { txidAlreadyUsed: true });
          return;
        }
      }
      // What the provider says it collected must be exactly what we asked for. Anything else is a person's decision.
      if (result.collected && a.status !== "SUCCEEDED" && a.status !== "UNDER_REVIEW") {
        // A charge in another currency is compared with the amount that was really asked for, not the dollar price.
        const asked = { amountMinor: a.chargeMinor ?? a.amountMinor, currency: a.chargeCurrency ?? a.currency };
        const sameAmount = result.collected.amountMinor === asked.amountMinor;
        const sameCurrency = result.collected.currency.toUpperCase() === asked.currency.toUpperCase();
        if (!sameAmount || !sameCurrency) {
          await moveAttempt(tx, a, "UNDER_REVIEW", source, {
            amountMismatch: true,
            expected: { amountMinor: asked.amountMinor.toString(), currency: asked.currency },
            collected: { amountMinor: result.collected.amountMinor.toString(), currency: result.collected.currency },
          });
          return;
        }
      }
      if (a.status === "SUCCEEDED") {
        // Idempotent replay: make sure settlement exists, but never write a second ledger.
        if (await settlePayment(tx, a, result)) newlyPaid = a.orderId;
        return;
      }
      if (a.status === "FAILED" || a.status === "CANCELLED" || a.status === "EXPIRED" || a.status === "REORGED") {
        // Money apparently arrived after a local terminal state. Never silently accept it.
        await moveAttempt(tx, a, "UNDER_REVIEW", source, { lateSuccess: true, providerReference: result.providerReference });
        return;
      }
      // Money that came late, or in the wrong amount, waits for a person: a page refresh or another callback must not
      // accept it. An admin does that with "reconcile".
      if (a.status === "UNDER_REVIEW" && source !== "ADMIN") return;
      const moved = await tx.paymentAttempt.updateMany({
        where: { id: attemptId, status: a.status },
        data: {
          status: "SUCCEEDED",
          verifiedAt: now,
          providerReference: result.providerReference ?? a.providerReference,
          failureCode: null,
          failureMessage: null,
          instructions: null,
        },
      });
      if (moved.count === 0) return;
      await tx.paymentAttemptEvent.create({ data: { attemptId, status: "SUCCEEDED", source, detail: { ...(result.detail ?? {}) } as Prisma.InputJsonValue } });
      if (await settlePayment(tx, { ...a, providerReference: result.providerReference ?? a.providerReference }, result)) newlyPaid = a.orderId;
      return;
    }

    if (result.status === "FAILED") {
      // The provider ended it, but some of the money is in it: that is never simply a failure.
      if (result.holdsMoney) {
        if (a.status !== "SUCCEEDED" && a.status !== "UNDER_REVIEW" && a.status !== "REORGED") await moveAttempt(tx, a, "UNDER_REVIEW", source, { endedWithMoney: true, ...(result.detail ?? {}) });
        return;
      }
      if (TERMINAL.includes(a.status)) return; // a late failure never overrides a success
      await moveAttempt(tx, a, "FAILED", source, result.detail, result.failure ?? { code: "PROVIDER_FAILED", message: "The provider reported the payment failed" });
      return;
    }

    // Part of the money came to a payment we had already closed.
    if (result.holdsMoney && (a.status === "FAILED" || a.status === "CANCELLED" || a.status === "EXPIRED")) {
      await moveAttempt(tx, a, "UNDER_REVIEW", source, { latePartPayment: true, ...(result.detail ?? {}) });
      return;
    }

    // PENDING: expire a prompt that has run out of time, otherwise leave it alone.
    // Unless the provider already has the money: then the time limit no longer matters, only its final answer does.
    if (!TERMINAL.includes(a.status) && a.status !== "UNDER_REVIEW" && !result.inFlight && a.expiresAt.getTime() < now.getTime()) {
      await moveAttempt(tx, a, "EXPIRED", source, { expired: true, ...(result.detail ?? {}) });
      return;
    }
    if ((a.status === "CREATED" || a.status === "REQUIRES_ACTION") && result.instructions) {
      await tx.paymentAttempt.updateMany({ where: { id: attemptId }, data: { status: "PENDING", instructions: result.instructions } });
    }
    // The customer has paid on the provider's page and a delayed method (a crypto transfer) is still confirming.
    if ((canGiveUp(a.provider) || a.provider === "USDT_TRC20") && a.status === "PENDING" && result.instructions && result.instructions !== a.instructions) {
      await tx.paymentAttempt.updateMany({ where: { id: attemptId, status: "PENDING" }, data: { instructions: result.instructions } });
    }
  }, TX_BUDGET);
  if (newlyPaid) await notifyPaymentConfirmed(newlyPaid);
}

/** What the ledger needs of an order to say whose money it is. */
type LedgerOrder = Omit<Parameters<typeof keptDiscount>[0], "shipments"> & { shipments: { sellerId: string; status: string; commissionMinor: bigint }[] };

async function settlePayment(
  tx: Prisma.TransactionClient,
  a: {
    id: string;
    orderId: string;
    amountMinor: bigint;
    provider: PaymentProvider;
    internalReference: string;
    providerReference: string | null;
    order: LedgerOrder;
  },
  result: ProviderResult,
): Promise<boolean> {
  const reference = result.providerReference ?? a.providerReference;
  const emptyCart = await takePaidItems(tx, a.orderId);
  const changed = await tx.payment.updateMany({
    where: { orderId: a.orderId, status: "PENDING" },
    data: {
      status: "PAID",
      verified: true,
      provider: a.provider,
      providerReference: reference,
      verifiedAt: new Date(),
      paidAt: new Date(),
    },
  });
  if (changed.count !== 1) return false;
  await emptyCart();
  await tx.paymentEvent.create({
    data: { orderId: a.orderId, status: "PAID", source: "PROVIDER", amountMinor: a.amountMinor, reference },
  });
  await postLedger(tx, a, reference);
  return true;
}

/** Allocation entries for one verified collection. Written once, when the payment becomes PAID. */
async function postLedger(
  tx: Prisma.TransactionClient,
  a: { id: string; orderId: string; amountMinor: bigint; provider: PaymentProvider; internalReference: string; order: LedgerOrder },
  reference: string | null,
): Promise<void> {
  const total = a.amountMinor;
  const shipping = a.order.shippingMinor;
  // A shop whose part was cancelled before the payment sells nothing here, so there is nothing to take a cut of.
  const commission = keptShipments(a.order.shipments).reduce((sum, s) => sum + s.commissionMinor, 0n);
  const tax = a.order.taxMinor;
  // Lazaada pays for a voucher, so the shops are owed what they would be without it.
  const voucher = keptDiscount(a.order);
  const sellerPayable = total + voucher - shipping - tax - commission;
  const memo = `${a.provider} ${reference ?? a.internalReference}`;
  const entries: { type: "COLLECTION" | "VOUCHER" | "COMMISSION" | "DELIVERY_FEE" | "TAX" | "SELLER_PAYABLE"; amountMinor: bigint }[] = [
    { type: "COLLECTION", amountMinor: total },
    { type: "VOUCHER", amountMinor: voucher },
    { type: "COMMISSION", amountMinor: commission },
    { type: "DELIVERY_FEE", amountMinor: shipping },
    { type: "TAX", amountMinor: tax },
    { type: "SELLER_PAYABLE", amountMinor: sellerPayable },
  ];
  await tx.financialLedgerEntry.createMany({
    data: entries
      .filter((e) => e.amountMinor > 0n)
      .map((e) => ({
        orderId: a.orderId,
        attemptId: a.id,
        type: e.type,
        amountMinor: e.amountMinor,
        currency: BASE_CURRENCY,
        memo,
      })),
  });
}

async function moveAttempt(
  tx: Prisma.TransactionClient,
  a: PaymentAttemptModel,
  to: PaymentAttemptStatus,
  source: AttemptSource,
  detail?: Record<string, unknown>,
  failure?: { code: string; message: string },
): Promise<void> {
  const moved = await tx.paymentAttempt.updateMany({
    where: { id: a.id, status: a.status },
    data: {
      status: to,
      ...(failure ? { failureCode: failure.code, failureMessage: failure.message } : {}),
    },
  });
  if (moved.count === 0) return;
  await tx.paymentAttemptEvent.create({
    data: { attemptId: a.id, status: to, source, ...(detail ? { detail: detail as Prisma.InputJsonValue } : {}) },
  });
}

/** Adds a line to an attempt's history without changing its state. */
export async function noteOnAttempt(attemptId: string, detail: Record<string, unknown>): Promise<void> {
  const { status } = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId }, select: { status: true } });
  await prisma.paymentAttemptEvent.create({ data: { attemptId, status, source: "PROVIDER", detail: detail as Prisma.InputJsonValue } });
}

/**
 * Closes attempts whose time ran out and that the provider never accepted (no provider reference), so a
 * customer who abandoned the screen does not leave a "live" attempt behind. Attempts the provider did accept are
 * left to `reconcilePending`, which asks the provider first: a timeout is not treated as a failure.
 */
export async function expireStaleAttempts(limit = 100): Promise<number> {
  const rows = await prisma.paymentAttempt.findMany({
    where: { status: { in: ["CREATED", "REQUIRES_ACTION", "PENDING"] }, providerReference: null, expiresAt: { lt: new Date() } },
    orderBy: { expiresAt: "asc" },
    take: limit,
    select: { id: true },
  });
  let n = 0;
  for (const row of rows) {
    try {
      await expireAttempt(row.id);
      n += 1;
    } catch {
      // another worker moved it first; nothing to do
    }
  }
  return n;
}

/** Re-queries every PENDING attempt that has run out of time. Returns how many settled. */
export async function reconcilePending(limit = 50): Promise<{ checked: number; settled: number; failed: number }> {
  const rows = await prisma.paymentAttempt.findMany({
    where: { status: "PENDING", providerReference: { not: null }, expiresAt: { lt: new Date() } },
    orderBy: { expiresAt: "asc" },
    take: limit,
  });
  let settled = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const view = await reconcileAttempt(row.id);
      if (view.status === "SUCCEEDED") settled += 1;
      else if (view.status === "FAILED" || view.status === "EXPIRED") failed += 1;
    } catch {
      // A provider outage must not stop the loop; the attempt stays PENDING for the next run.
    }
  }
  return { checked: rows.length, settled, failed };
}

/** A ZazaPay address can be paid long after it was made, and its list goes by when it was made. */
const LOOK_BACK_DAYS = { PAYSTACK: 3, ZAZAPAY: 30 } as const;

/** Every attempt of ours starts with this, so payments made elsewhere on the same Paystack or ZazaPay account are left alone. */
const OUR_REFERENCE = /^PAY-/;

/**
 * Looks back over what Paystack or ZazaPay says was paid and applies anything we missed: a callback that never arrived for a payment
 * the customer had cancelled or that had run out of time. Those attempts are closed here, so nothing else would ever ask
 * about them again. Each one is verified in the usual way, so late money goes to review rather than straight to paid.
 */
export async function recoverMissedPayments(provider: "PAYSTACK" | "ZAZAPAY" = "PAYSTACK", days = LOOK_BACK_DAYS[provider]): Promise<{ checked: number; recovered: number; unknown: number; complete: boolean }> {
  const client = clientFor(provider);
  if (!client?.listPaid) return { checked: 0, recovered: 0, unknown: 0, complete: true };
  const { references, complete } = await client.listPaid(new Date(Date.now() - days * 24 * 60 * 60_000));
  const ours = [...new Set(references.filter((r) => OUR_REFERENCE.test(r)))];
  const rows = await prisma.paymentAttempt.findMany({ where: { provider, internalReference: { in: ours } }, select: { id: true, provider: true, internalReference: true, status: true } });
  let recovered = 0;
  for (const row of rows) {
    if (row.status === "SUCCEEDED" || row.status === "UNDER_REVIEW") continue;
    try {
      const { status } = await syncAttempt({ id: row.id, provider: row.provider, providerReference: row.internalReference });
      if (status === "SUCCEEDED") recovered += 1;
    } catch {
      // The provider could not confirm this one now; tomorrow's run looks at it again
    }
  }
  return { checked: ours.length, recovered, unknown: ours.length - rows.length, complete };
}

/** Finds an attempt from a provider callback. The body is only ever used as a lookup key. */
export async function attemptForCallback(provider: PaymentProvider, providerReference: string | null, externalReference: string | null): Promise<AttemptRow | null> {
  if (providerReference) {
    const byProvider = await prisma.paymentAttempt.findFirst({ where: { provider, providerReference }, include: attemptInclude });
    if (byProvider) return byProvider;
  }
  if (externalReference) {
    return prisma.paymentAttempt.findFirst({ where: { provider, internalReference: externalReference }, include: attemptInclude });
  }
  return null;
}

export function supportedProviders(): readonly PaymentProvider[] {
  return PAYMENT_PROVIDERS;
}
