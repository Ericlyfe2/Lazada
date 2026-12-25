import { paymentConfig } from "../payments/config.js";
import { healthFor } from "../payments/registry.js";
import { chargeView, paystackQuote } from "../payments/paystackCharge.js";
import { addressFields } from "../../lib/address.js";
import { Router } from "express";
import {
  RATE_SCALE,
  CHECKOUT_TAX_MINOR, SHIPPING_MINOR,
  convertCart,
  convertMinor,
  toMoney,
  toMoneyWith,
  baseContext,
  orderCreateSchema,
  ordersQuerySchema,
  METHOD_LABELS,
  maskPhone,
  BASE_CURRENCY,
  type OrderPayload,
  type RateContext,
  type ReceiptPayload,
  type SavedAddress,
  ZAZAPAY_MIN_MINOR,
} from "@lazaada/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { lockCart, unpaidOrders } from "../cart/unpaidOrders.js";
import { cancelOrder, releaseUnpaid } from "./fulfilment.js";
import { ORDER_VIEW_WHERE } from "./views.js";
import { requireVoucher } from "../vouchers/service.js";
import { isOnSale, linkInclude, photoOf } from "../products/mapper.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { commissionOn, platformBps } from "../payouts/service.js";

export const ordersRouter = Router();


const orderInclude = {
  items: { include: { product: { select: { slug: true, ...linkInclude } } } },
  payment: true,
  shipments: { include: { seller: { select: { name: true } } } },
  voucher: { select: { name: true } },
  // Only the newest attempt is ever shown to a customer; history stays in the attempt tables.
  paymentAttempts: { orderBy: { createdAt: "desc" }, take: 1 },
} as const;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

/** Checkout choice -> stored payment method and, for online methods, the provider collecting it. */
const METHOD_MAP = {
  momo: { method: "MOMO", provider: null },
  cod: { method: "COD", provider: null },
  mtn: { method: "MTN_MOMO", provider: "MTN_MOMO" },
  telecel: { method: "TELECEL_CASH", provider: "TELECEL_CASH" },
  flash: { method: "FLASH", provider: "FLASH" },
  card: { method: "STRIPE", provider: "STRIPE" },
  crypto: { method: "STRIPE", provider: "STRIPE" },
  paypal: { method: "PAYPAL", provider: "PAYPAL" },
  paypal_crypto: { method: "PAYPAL", provider: "PAYPAL" },
  paystack: { method: "PAYSTACK", provider: "PAYSTACK" },
  usdt: { method: "USDT_TRC20", provider: "USDT_TRC20" },
  zazapay: { method: "ZAZAPAY", provider: "ZAZAPAY" },
} as const;

/** Set when this order's money is taken in another currency: the exact charge once a payment has started, else only that it will be. */
function foreignCharge(o: OrderRow): string | null {
  if (o.payment?.method !== "PAYSTACK") return null;
  const charge = o.paymentAttempts[0]?.provider === "PAYSTACK" ? chargeView(o.paymentAttempts[0]) : null;
  if (charge) return `${charge.currency} ${charge.amount} by Paystack`;
  return !o.paymentAttempts[0] && paymentConfig().paystack.config?.currency === "GHS" ? "Ghana cedis by Paystack" : null;
}

/** Renders an order at its FROZEN rate, never today's. */
function toOrderPayload(o: OrderRow): OrderPayload {
  const ctx: RateContext = { code: o.displayCurrency, rateScaled: o.fxRateScaled, fetchedAt: o.placedAt };
  const ghs = o.displayCurrency === BASE_CURRENCY; // shown in the stored currency: no conversion
  const itemBase = o.items.map((i) => i.unitPriceMinor * BigInt(i.qty));
  // items + shipping + tax converted together so displayed parts always sum to the displayed total
  const parts = [...itemBase, o.shippingMinor, ...(o.taxMinor > 0n ? [o.taxMinor] : [])];
  const conv = convertCart(parts, o.fxRateScaled);
  const disp = (idx: number): bigint => (ghs ? (parts[idx] ?? 0n) : (conv.lines[idx] ?? 0n));
  const itemsDisplaySum = itemBase.reduce((acc, _b, idx) => acc + disp(idx), 0n);
  const totalDisplay = ghs ? o.totalMinor : (o.displayTotalMinor ?? convertMinor(o.totalMinor, o.fxRateScaled));
  // what the parts come to less the total, so the displayed lines still add up to the last pesewa
  const discountDisplay = o.discountMinor === 0n ? 0n : ghs ? o.discountMinor : conv.total - totalDisplay;
  const charged = toMoney(o.totalMinor, baseContext(o.placedAt));
  return {
    id: o.id,
    status: o.status,
    placedAt: o.placedAt.toISOString(),
    displayCurrency: o.displayCurrency,
    frozenRate: toMoney(0n, ctx).rate,
    items: o.items.map((i, idx) => ({
      productId: i.productId,
      slug: isOnSale(i.product) ? i.product.slug : null,
      imageUrl: photoOf(i.product),
      title: i.titleSnapshot,
      qty: i.qty,
      unitPrice: toMoney(i.unitPriceMinor, ctx),
      lineTotal: toMoneyWith(itemBase[idx] ?? 0n, disp(idx), ctx),
    })),
    subtotal: toMoneyWith(o.subtotalMinor, itemsDisplaySum, ctx),
    shipping: toMoneyWith(o.shippingMinor, disp(itemBase.length), ctx),
    tax: toMoneyWith(o.taxMinor, disp(itemBase.length + 1), ctx),
    discount: toMoneyWith(o.discountMinor, discountDisplay, ctx),
    voucher: o.voucher?.name ?? null,
    total: toMoneyWith(o.totalMinor, totalDisplay, ctx),
    charged: charged,
    settlementNote: foreignCharge(o)
      ? `Total ${charged.formatted}, charged in ${foreignCharge(o)}.`
      : ghs
      ? `Total ${charged.formatted}, charged in US dollars.`
      : `${toMoneyWith(o.totalMinor, totalDisplay, ctx).formatted} shown. Charged as ${charged.formatted} at the rate when you ordered.`,
    payment: o.payment ? { method: o.payment.method, status: o.payment.status, amount: toMoney(o.payment.amountMinor, ctx) } : null,
    paymentAttempt: (() => {
      const a = o.paymentAttempts[0];
      return a
        ? { id: a.id, provider: a.provider, status: a.status, instructions: a.instructions, expiresAt: a.expiresAt.toISOString() }
        : null;
    })(),
    shipments: o.shipments.map((s) => ({ seller: s.seller.name, status: s.status })),
    canCancel: o.shipments.length > 0 && o.shipments.every((s) => s.status === "PROCESSING"),
  };
}

ordersRouter.post("/orders", rateLimit(30, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const body = parse(orderCreateSchema, req.body);
  const cart = await prisma.cart.findFirst({ where: { userId } });
  const items = cart
    ? await prisma.cartItem.findMany({ where: { cartId: cart.id }, include: { variant: { include: { product: { include: { seller: true } } } } } })
    : [];
  if (!cart || items.length === 0) throw new AppError(409, "CART_EMPTY", "Your cart is empty");

  const repriced = items.filter((i) => i.unitPriceMinor !== i.variant.product.priceMinor + i.variant.priceDeltaMinor);
  if (repriced.length > 0) {
    for (const i of repriced) {
      await prisma.cartItem.updateMany({ where: { id: i.id }, data: { unitPriceMinor: i.variant.product.priceMinor + i.variant.priceDeltaMinor } });
    }
    throw new AppError(409, "PRICE_CHANGED", `The price of ${repriced[0]!.variant.product.title} changed; check your cart and try again`);
  }

  const subtotal = items.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n);
  const allFree = items.every((i) => i.variant.product.freeShipping);
  const sourcedQuote = await (async (): Promise<bigint | null> => {
    if (items.length === 0 || !items.every((i) => i.variant.product.source === "SOURCED")) return null;
    const offers = await prisma.supplierOffer.findMany({
      where: { productVariantId: { in: items.map((i) => i.variantId) }, active: true },
      orderBy: { priority: "asc" },
      select: { productVariantId: true, shippingMinor: true },
    });
    const byVariant = new Map<string, bigint | null>();
    for (const o of offers) if (!byVariant.has(o.productVariantId)) byVariant.set(o.productVariantId, o.shippingMinor);
    let sum = 0n;
    for (const i of items) {
      const q = byVariant.get(i.variantId);
      if (q === null || q === undefined) return null;
      sum += q * BigInt(i.qty);
    }
    return sum;
  })();
  const EXPRESS_UPLIFT = SHIPPING_MINOR.express - SHIPPING_MINOR.standard;
  let shipping: bigint;
  if (allFree && body.shippingMethod === "standard") shipping = 0n;
  else if (sourcedQuote !== null) shipping = body.shippingMethod === "standard" ? sourcedQuote : sourcedQuote + EXPRESS_UPLIFT;
  else shipping = SHIPPING_MINOR[body.shippingMethod];
  const tax = CHECKOUT_TAX_MINOR;
  const ctx = req.currency;
  const wanted = body.voucherId ? { userId, voucherId: body.voucherId, subtotalMinor: subtotal } : null;
  const voucher = wanted ? await requireVoucher(prisma, { ...wanted, cartId: cart.id }, ctx) : null;
  const discount = voucher?.discountMinor ?? 0n;
  const total = subtotal + shipping + tax - discount;
  // Freeze the rate used right now onto the order.
  const frozen = ctx.code === BASE_CURRENCY ? RATE_SCALE : ctx.rateScaled;

  const gone = items.find((i) => i.variant.product.status !== "ACTIVE" || i.variant.product.seller.status !== "APPROVED");
  if (gone) throw new AppError(409, "PRODUCT_UNAVAILABLE", `${gone.variant.product.title} is no longer available`);

  const platform = await platformBps();
  const mapped = METHOD_MAP[body.paymentMethod];
  // The Ghana mobile-money methods only move cedis. A dollar shop does not take an order on them unless an operator turned them on.
  if (["momo", "mtn", "telecel"].includes(body.paymentMethod) && !paymentConfig().ghsWallets) {
    throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "That payment method is not available. Choose another way to pay.");
  }
  if ((body.paymentMethod === "cod" || body.paymentMethod === "momo") && !paymentConfig().payOnDelivery) {
    throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "Pay on delivery is not available. Choose another way to pay.");
  }

  // Card and crypto are paid on Stripe's page, so an order is only taken on them while Stripe can really be used.
  if (body.paymentMethod === "card" || body.paymentMethod === "crypto") {
    const stripe = paymentConfig().stripe.config;
    if (!healthFor("STRIPE").available || (body.paymentMethod === "crypto" && !stripe?.cryptoEnabled)) {
      throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "That payment method is not available. Choose another way to pay.");
    }
  }

  // The same for PayPal and PayPal's Pay with Crypto.
  if (body.paymentMethod === "paypal" || body.paymentMethod === "paypal_crypto") {
    if (!healthFor("PAYPAL").available || (body.paymentMethod === "paypal_crypto" && !paymentConfig().paypal.config?.cryptoEnabled)) {
      throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "That payment method is not available. Choose another way to pay.");
    }
  }

  // USDT is settled on-chain and only offered while the Tron receiver is configured and verified.
  if (body.paymentMethod === "usdt" && !healthFor("USDT_TRC20").available) {
    throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "That payment method is not available. Choose another way to pay.");
  }

  // ZazaPay takes nothing under its minimum. Say so before an order exists.
  if (body.paymentMethod === "zazapay") {
    if (!healthFor("ZAZAPAY").available) throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "That payment method is not available. Choose another way to pay.");
    if (total < BigInt(ZAZAPAY_MIN_MINOR)) throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", "Crypto payments start at $50. Choose another way to pay.");
  }

  // Paystack also needs an exchange rate, an email address and a minimum amount. Say so before an order exists.
  if (body.paymentMethod === "paystack") {
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    const quote = await paystackQuote(total, email);
    if ("problem" in quote) throw new AppError(400, "PAYMENT_METHOD_UNAVAILABLE", quote.problem);
  }

  // A remote Postgres adds latency per statement; the default 5s transaction
  // budget can expire while the nested writes are still in flight.
  const online = mapped.provider !== null;
  const { order, reused } = await prisma.$transaction(async (tx) => {
    // One checkout of this cart at a time, and only on the cart that was priced above.
    await lockCart(tx, cart.id);
    const now = await tx.cartItem.findMany({ where: { cartId: cart.id } });
    const same = now.length === items.length && items.every((i) => now.some((n) => n.id === i.id && n.variantId === i.variantId && n.qty === i.qty && n.unitPriceMinor === i.unitPriceMinor));
    if (!same) throw new AppError(409, "CART_CHANGED", "Your cart changed; check it and try again");
    // The same address used again is reused, so a customer's saved list does not fill with copies.
    const addressData = { ...body.address, line2: body.address.line2 || null, userId };
    const known = await tx.address.findFirst({ where: addressData });

    // The shopper started to pay for this cart before and came back. The same purchase is the same order; a changed one replaces it.
    const earlier = await unpaidOrders(tx, cart.id);
    const match = online && earlier.find((o) =>
      o.addressId === known?.id && o.subtotalMinor === subtotal && o.shippingMinor === shipping && o.taxMinor === tax && o.voucherId === (voucher?.id ?? null) && o.totalMinor === total && o.displayCurrency === ctx.code &&
      o.payment?.amountMinor === total && o.shipments.every((s) => s.status === "PROCESSING") &&
      o.items.length === items.length && items.every((i) => o.items.some((x) => x.variantId === i.variantId && x.qty === i.qty && x.unitPriceMinor === i.unitPriceMinor)));
    // One that may still be paid is never cancelled: it stays in My orders.
    const kept = new Set<string>();
    for (const o of earlier) {
      if (o.id !== (match ? match.id : null) && !(await releaseUnpaid(tx, o.id))) for (const i of o.items) kept.add(i.variantId ?? "");
    }
    if (match) return { order: await tx.order.findUniqueOrThrow({ where: { id: match.id }, include: orderInclude }), reused: true };
    // Asked again now that an earlier order has let go of the voucher, or has not because its payment may still arrive.
    if (wanted) await requireVoucher(tx, wanted, ctx);

    // Paid on delivery: the order is final, so the items leave the cart now. Paid online: they leave when the money is confirmed.
    if (!online) await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    // Conditional decrement: succeeds only while enough stock is left. Fixed order avoids deadlocks.
    for (const i of [...items].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
      const ok = await tx.productVariant.updateMany({ where: { id: i.variantId, stock: { gte: i.qty } }, data: { stock: { decrement: i.qty } } });
      if (ok.count === 0 && kept.has(i.variantId)) {
        throw new AppError(409, "UNPAID_ORDER_HOLDS_STOCK", `Your earlier unpaid order is holding the last of ${i.variant.product.title}. Finish paying for it in My orders, or try again after that payment runs out of time.`);
      }
      if (ok.count === 0) throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock left for ${i.variant.product.title}`);
      await tx.product.update({ where: { id: i.variant.productId }, data: { soldCount: { increment: i.qty } } });
    }
    const address = known ?? (await tx.address.create({ data: addressData }));
    const created = await tx.order.create({
      data: {
        userId,
        addressId: address.id,
        cartId: online ? cart.id : null,
        status: "PROCESSING",
        subtotalMinor: subtotal,
        shippingMinor: shipping,
        taxMinor: tax,
        voucherId: voucher?.id ?? null,
        discountMinor: discount,
        totalMinor: total,
        displayTotalMinor: ctx.code === BASE_CURRENCY ? total : convertMinor(total, frozen),
        displayCurrency: ctx.code,
        fxRateScaled: frozen,
        items: {
          create: items.map((i) => ({
            productId: i.variant.productId,
            titleSnapshot: i.variant.product.title,
            qty: i.qty,
            unitPriceMinor: i.unitPriceMinor,
            sellerId: i.variant.product.sellerId,
            variantId: i.variantId,
          })),
        },
        shipments: {
          create: [...new Set(items.map((i) => i.variant.product.sellerId))].map((sellerId) => {
            const theirs = items.filter((i) => i.variant.product.sellerId === sellerId);
            const commissionBps = theirs[0]!.variant.product.seller.commissionBps ?? platform;
            return { sellerId, commissionBps, commissionMinor: commissionOn(theirs.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n), commissionBps) };
          }),
        },
        payment: { create: { method: mapped.method, provider: mapped.provider, amountMinor: total } },
      },
      include: orderInclude,
    });
    return { order: created, reused: false };
  }, { maxWait: 10_000, timeout: 20_000 });
  await bumpFeedVersion();
  res.status(reused ? 200 : 201).json(toOrderPayload(order));
});

/** Addresses this customer has delivered to before, newest first, one entry per distinct address. */
ordersRouter.get("/me/addresses", async (req, res) => {
  const recent = await prisma.order.findMany({ where: { userId: requireUser(req), addressId: { not: null } }, orderBy: { placedAt: "desc" }, take: 30, include: { address: true } });
  const seen = new Set<string>();
  const items: SavedAddress[] = [];
  for (const o of recent) {
    const a = o.address;
    if (!a) continue;
    const key = [a.name, a.phone, a.line1, a.line2, a.city, a.region, a.postalCode].join("|").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ id: a.id, ...addressFields(a) });
    if (items.length === 5) break;
  }
  res.json({ items });
});

/** Tracking for the parcels suppliers have sent. Only fields a customer needs; a link is passed on only if it is https. */
async function parcelsFor(orderIds: string[]): Promise<Map<string, NonNullable<OrderPayload["parcels"]>>> {
  const out = new Map<string, NonNullable<OrderPayload["parcels"]>>();
  if (orderIds.length === 0) return out;
  const rows = await prisma.supplierShipment.findMany({ where: { supplierOrder: { orderId: { in: orderIds } } }, orderBy: { createdAt: "asc" }, include: { supplierOrder: { select: { orderId: true } } } });
  for (const r of rows) {
    const list = out.get(r.supplierOrder.orderId) ?? [];
    list.push({ carrier: r.carrier, trackingNumber: r.trackingNumber, trackingUrl: r.trackingUrl?.startsWith("https://") ? r.trackingUrl : null, status: r.status, estimatedDelivery: r.estimatedDelivery?.toISOString() ?? null });
    out.set(r.supplierOrder.orderId, list);
  }
  return out;
}

ordersRouter.post("/orders/:id/cancel", async (req, res) => {
  const userId = requireUser(req);
  await cancelOrder(param(req, "id"), userId);
  await bumpFeedVersion();
  res.json(toOrderPayload(await prisma.order.findUniqueOrThrow({ where: { id: param(req, "id") }, include: orderInclude })));
});

ordersRouter.get("/orders", async (req, res) => {
  const userId = requireUser(req);
  const { view, cursor, limit } = parse(ordersQuerySchema, req.query);
  // a cursor is an order id, so it must be one of this customer's
  if (cursor && !(await prisma.order.findFirst({ where: { id: cursor, userId }, select: { id: true } }))) throw new AppError(400, "CURSOR_INVALID", "Invalid cursor");
  const found = await prisma.order.findMany({
    where: { userId, ...ORDER_VIEW_WHERE[view] },
    orderBy: [{ placedAt: "desc" }, { id: "desc" }],
    include: orderInclude,
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const rows = found.slice(0, limit);
  const nextCursor = found.length > limit ? (rows.at(-1)?.id ?? null) : null;
  const parcels = await parcelsFor(rows.map((r) => r.id));
  res.json({ nextCursor, orders: rows.map((r) => ({ ...toOrderPayload(r), ...(parcels.has(r.id) ? { parcels: parcels.get(r.id) } : {}) })) });
});

/**
 * A receipt for one order, shown at the rate frozen when it was placed. It says plainly whether a payment provider
 * confirmed the money or someone recorded it by hand, and never shows a full wallet number.
 */
ordersRouter.get("/orders/:id/receipt", async (req, res) => {
  const row = await prisma.order.findFirst({
    where: { id: param(req, "id"), userId: requireUser(req) },
    include: { ...orderInclude, address: true, shipments: { include: { seller: { select: { id: true, name: true } } } }, paymentAttempts: { where: { status: "SUCCEEDED" }, orderBy: { verifiedAt: "desc" }, take: 1 } },
  });
  if (!row || !row.payment) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  const payload = toOrderPayload(row); // only a successful attempt is loaded above, so the note states what was really charged
  const shopOf = new Map(row.shipments.map((s) => [s.seller.id, s.seller.name]));
  const won = row.paymentAttempts[0];
  const confirmation: ReceiptPayload["payment"]["confirmation"] = row.payment.verified ? "provider" : row.payment.status === "PAID" ? "manual" : "none";
  const body: ReceiptPayload = {
    orderId: row.id,
    number: row.id.slice(0, 8).toUpperCase(),
    placedAt: payload.placedAt,
    status: payload.status,
    deliverTo: row.address ? addressFields(row.address) : null,
    lines: row.items.map((i, idx) => ({
      shop: shopOf.get(i.sellerId ?? "") ?? "Shop",
      title: payload.items[idx]?.title ?? i.titleSnapshot,
      qty: i.qty,
      unitPrice: payload.items[idx]?.unitPrice ?? payload.subtotal,
      lineTotal: payload.items[idx]?.lineTotal ?? payload.subtotal,
    })),
    subtotal: payload.subtotal,
    shipping: payload.shipping,
    tax: payload.tax,
    discount: payload.discount,
    voucher: payload.voucher,
    total: payload.total,
    charged: payload.charged,
    settlementNote: payload.settlementNote,
    payment: {
      method: row.payment.method,
      methodLabel: METHOD_LABELS[row.payment.method] ?? row.payment.method,
      status: row.payment.status,
      confirmation,
      amount: payload.payment?.amount ?? payload.total,
      paidAt: row.payment.paidAt?.toISOString() ?? null,
      reference: confirmation === "provider" ? row.payment.providerReference : null,
      wallet: won?.phone ? maskPhone(won.phone) : null,
    },
  };
  res.setHeader("Cache-Control", "no-store");
  res.json(body);
});

ordersRouter.get("/orders/:id", async (req, res) => {
  const row = await prisma.order.findFirst({
    where: { id: param(req, "id"), userId: requireUser(req) },
    include: orderInclude,
  });
  if (!row) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  res.json(toOrderPayload(row));
});
