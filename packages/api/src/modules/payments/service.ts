import { randomUUID } from "node:crypto";
import type { PaymentAttempt as PaymentAttemptModel, Prisma } from "@prisma/client";
import {
  PAYMENT_PROVIDERS,
  PROVIDER_LABELS,
  PROVIDER_PHONE_RULES,
  maskPhone,
  BASE_CURRENCY,
  minorToDecimalString,
  phoneForProvider,
  type PaymentAttemptStatus,
  type PaymentAttemptView,
  type PaymentMethodsPayload,
  type PaymentMethodOption,
  type PaymentProvider,
  type StripeMethod,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { dec } from "../catalog/products.js";
import { TX_BUDGET } from "../orders/fulfilment.js";
import { paymentConfig } from "./config.js";
import { notifyPaymentConfirmed } from "./notify.js";
import { healthFor, providerHealth, clientFor } from "./registry.js";
import { ProviderError, type ProviderResult } from "./providers/types.js";
import type { PaymentInitiateInput } from "@lazaada/shared";

export type AttemptSource = "CUSTOMER" | "PROVIDER" | "SYSTEM" | "ADMIN";

const attemptInclude = { flash: true } as const;
type AttemptRow = Prisma.PaymentAttemptGetPayload<{ include: typeof attemptInclude }>;

const ACTIVE: PaymentAttemptStatus[] = ["CREATED", "REQUIRES_ACTION", "PENDING", "UNDER_REVIEW"];
const TERMINAL: PaymentAttemptStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED", "REORGED"];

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
  };
}

function stripeMethodOf(metadata: unknown): StripeMethod {
  const m = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)["stripeMethod"] : null;
  return m === "crypto" ? "crypto" : "card";
}

/** Stripe refuses a payment page shorter than 30 minutes, so a Stripe attempt always lives at least that long (plus a margin). */
const STRIPE_ATTEMPT_MIN_MINUTES = 35;
/** The Stripe page closes this long before our attempt does, so a payment can never land after we gave up on it. */
const STRIPE_CLOSE_EARLY_MS = 3 * 60_000;

/** What the checkout screen shows for each way to pay. Order: the three online methods, then pay on delivery. */
export function listMethods(): PaymentMethodsPayload {
  const health = providerHealth();
  const byProvider = new Map(health.map((h) => [h.provider, h]));
  const cedis = paymentConfig().ghsWallets;
  const online = (provider: PaymentProvider, id: PaymentMethodOption["id"], description: string): PaymentMethodOption => {
    const h = byProvider.get(provider)!;
    return { id, provider, label: h.label, description, online: true, available: h.available, disabledReason: h.available ? null : h.detail };
  };
  return {
    live: paymentConfig().live,
    methods: [
      // Ghana cedi wallets are only offered by a shop that settles in cedis (ALLOW_GHS_WALLETS); this one charges US dollars.
      ...stripeOptions(byProvider.get("STRIPE")!.available),
      ...(cedis ? [online("MTN_MOMO", "mtn", "Approve a prompt on your MTN MoMo phone."), online("TELECEL_CASH", "telecel", "Approve a prompt on your Telecel Cash phone.")] : []),
      online("FLASH", "flash", "Pay from a Flashcoin wallet (available only once the network is verified)."),
      { id: "cod", provider: null, label: "Pay on delivery", description: "Pay the courier when your order arrives.", online: false, available: true, disabledReason: null },
      ...(cedis ? [{ id: "momo" as const, provider: null, label: "Mobile money on delivery", description: "Send mobile money to the rider on arrival.", online: false, available: true, disabledReason: null }] : []),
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
  /** The public address of this site, used for the Stripe return links. */
  origin = "",
): Promise<PaymentAttemptView> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    include: { payment: true },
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

  // Do not start a second charge while one is still live for this order and provider.
  const active = await prisma.paymentAttempt.findFirst({
    where: { orderId, provider: input.provider, status: { in: ACTIVE } },
    orderBy: { createdAt: "desc" },
    include: attemptInclude,
  });
  const stripeMethod: StripeMethod = input.stripeMethod ?? "card";
  if (active && active.provider === "STRIPE" && active.status !== "UNDER_REVIEW" && active.expiresAt.getTime() >= Date.now()) {
    // Back to checkout with a payment page still open: hand the same page back rather than make a second one.
    if (active.redirectUrl && stripeMethodOf(active.metadata) === stripeMethod) return toAttemptView(active);
    // They switched between card and crypto. Close the old page so only one can ever be paid.
    if (await closeStripePage(active.id)) throw new AppError(409, "ATTEMPT_IN_PROGRESS", "That payment just changed. Check your order, then try again if it is not paid.", { attemptId: active.id });
  } else if (active && active.status !== "UNDER_REVIEW" && active.expiresAt.getTime() < Date.now()) {
    await expireAttempt(active.id);
  } else if (active) {
    throw new AppError(409, "ATTEMPT_IN_PROGRESS", "A payment for this order is already in progress", { attemptId: active.id });
  }

  const health = healthFor(input.provider);
  if (!health.available) throw new AppError(409, "PROVIDER_UNAVAILABLE", health.detail, { provider: input.provider });

  if (input.provider === "STRIPE" && stripeMethod === "crypto" && !paymentConfig().stripe.config?.cryptoEnabled) {
    throw new AppError(409, "PROVIDER_UNAVAILABLE", "Crypto payments are not available right now. Pay by card instead.", { provider: input.provider });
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
  const ttlMinutes = input.provider === "STRIPE" ? Math.max(paymentConfig().attemptTtlMinutes, STRIPE_ATTEMPT_MIN_MINUTES) : paymentConfig().attemptTtlMinutes;
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
  const internalReference = `PAY-${randomUUID()}`;

  let attempt: AttemptRow;
  try {
    attempt = await prisma.paymentAttempt.create({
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
      },
      include: attemptInclude,
    });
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
      ...(input.provider === "STRIPE"
        ? {
            hosted: {
              method: stripeMethod,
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
    if (pe.unconfirmed && input.provider !== "STRIPE") {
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

/** Records the provider's acceptance and moves the payment record onto the online provider. */
async function acceptInitiation(attemptId: string, result: ProviderResult): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId} FOR UPDATE`;
    const a = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    const moved = await tx.paymentAttempt.updateMany({
      where: { id: attemptId, status: "CREATED" },
      data: { status: "PENDING", providerReference: result.providerReference, instructions: result.instructions, redirectUrl: result.redirectUrl ?? null },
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
    result = await client.status(row.providerReference);
  } catch (e) {
    // Only a real 4xx answer is a refusal; an unreadable 2xx body or a 5xx is the provider's fault, so it is a gateway error.
    if (e instanceof ProviderError) throw new AppError(e.status && e.status >= 400 && e.status < 500 ? 409 : 502, "PROVIDER_ERROR", e.message);
    throw new AppError(502, "PROVIDER_ERROR", "The provider could not be reached");
  }
  await applyProviderResult(row.id, result, source);
  return view(row.id);
}

export async function cancelAttempt(userId: string, attemptId: string): Promise<PaymentAttemptView> {
  const row = await prisma.paymentAttempt.findFirst({ where: { id: attemptId, userId }, include: attemptInclude });
  if (!row) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
  if (row.status === "PENDING" && row.provider !== "STRIPE") {
    throw new AppError(409, "PAYMENT_IN_FLIGHT", "A prompt is already with your provider; wait for it to finish");
  }
  if (!ACTIVE.includes(row.status)) return toAttemptView(row);
  // A Stripe page can be closed from our side, but only if it has not been paid. Ask Stripe first; if it was paid in the
  // meantime, that wins and the attempt settles instead of being cancelled.
  if (row.provider === "STRIPE" && row.providerReference) {
    const settled = await closeStripePage(row.id);
    if (settled) return view(attemptId);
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
      include: { order: { include: { shipments: true } } },
    });
    const now = new Date();

    if (result.status === "SUCCEEDED") {
      // What the provider says it collected must be exactly what we asked for. Anything else is a person's decision.
      if (result.collected && a.status !== "SUCCEEDED" && a.status !== "UNDER_REVIEW") {
        const sameAmount = result.collected.amountMinor === a.amountMinor;
        const sameCurrency = result.collected.currency.toUpperCase() === a.currency.toUpperCase();
        if (!sameAmount || !sameCurrency) {
          await moveAttempt(tx, a, "UNDER_REVIEW", source, {
            amountMismatch: true,
            expected: { amountMinor: a.amountMinor.toString(), currency: a.currency },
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
      if (TERMINAL.includes(a.status)) return; // a late failure never overrides a success
      await moveAttempt(tx, a, "FAILED", source, result.detail, result.failure ?? { code: "PROVIDER_FAILED", message: "The provider reported the payment failed" });
      return;
    }

    // PENDING: expire a prompt that has run out of time, otherwise leave it alone.
    if (!TERMINAL.includes(a.status) && a.expiresAt.getTime() < now.getTime()) {
      await moveAttempt(tx, a, "EXPIRED", source, { expired: true, ...(result.detail ?? {}) });
      return;
    }
    if ((a.status === "CREATED" || a.status === "REQUIRES_ACTION") && result.instructions) {
      await tx.paymentAttempt.updateMany({ where: { id: attemptId }, data: { status: "PENDING", instructions: result.instructions } });
    }
    // Stripe: the customer has paid on Stripe's page and a delayed method (a stablecoin transfer) is still confirming.
    if (a.provider === "STRIPE" && a.status === "PENDING" && result.instructions && result.instructions !== a.instructions) {
      await tx.paymentAttempt.updateMany({ where: { id: attemptId, status: "PENDING" }, data: { instructions: result.instructions } });
    }
  }, TX_BUDGET);
  if (newlyPaid) await notifyPaymentConfirmed(newlyPaid);
}

async function settlePayment(
  tx: Prisma.TransactionClient,
  a: {
    id: string;
    orderId: string;
    amountMinor: bigint;
    provider: PaymentProvider;
    internalReference: string;
    providerReference: string | null;
    order: { shipments: { commissionMinor: bigint }[]; shippingMinor: bigint };
  },
  result: ProviderResult,
): Promise<boolean> {
  const reference = result.providerReference ?? a.providerReference;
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
  await tx.paymentEvent.create({
    data: { orderId: a.orderId, status: "PAID", source: "PROVIDER", amountMinor: a.amountMinor, reference },
  });
  await postLedger(tx, a, reference);
  return true;
}

/** Allocation entries for one verified collection. Written once, when the payment becomes PAID. */
async function postLedger(
  tx: Prisma.TransactionClient,
  a: { id: string; orderId: string; amountMinor: bigint; provider: PaymentProvider; internalReference: string; order: { shipments: { commissionMinor: bigint }[]; shippingMinor: bigint } },
  reference: string | null,
): Promise<void> {
  const total = a.amountMinor;
  const shipping = a.order.shippingMinor;
  const commission = a.order.shipments.reduce((sum, s) => sum + s.commissionMinor, 0n);
  const sellerPayable = total - shipping - commission;
  const memo = `${a.provider} ${reference ?? a.internalReference}`;
  const entries: { type: "COLLECTION" | "COMMISSION" | "DELIVERY_FEE" | "SELLER_PAYABLE"; amountMinor: bigint }[] = [
    { type: "COLLECTION", amountMinor: total },
    { type: "COMMISSION", amountMinor: commission },
    { type: "DELIVERY_FEE", amountMinor: shipping },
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
