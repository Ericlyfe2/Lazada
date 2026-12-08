import { Router } from "express";
import {
  RATE_SCALE,
  SHIPPING_MINOR,
  convertCart,
  toMoney,
  toMoneyWith,
  baseContext,
  orderCreateSchema,
  type OrderPayload,
  type RateContext,
} from "@lazaada/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { cancelOrder } from "./fulfilment.js";
import { commissionOn, platformBps } from "../payouts/service.js";

export const ordersRouter = Router();


const orderInclude = { items: true, payment: true, shipments: { include: { seller: { select: { name: true } } } } } as const;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

/** Renders an order at its FROZEN rate, never today's. */
function toOrderPayload(o: OrderRow): OrderPayload {
  const ctx: RateContext = { code: o.displayCurrency, rateScaled: o.fxRateScaled, fetchedAt: o.placedAt };
  const ghs = o.displayCurrency === "GHS";
  const itemBase = o.items.map((i) => i.unitPriceMinor * BigInt(i.qty));
  // items + shipping converted together so displayed parts always sum to the displayed total
  const conv = convertCart([...itemBase, o.shippingMinor], o.fxRateScaled);
  const disp = (idx: number): bigint => (ghs ? ([...itemBase, o.shippingMinor][idx] ?? 0n) : (conv.lines[idx] ?? 0n));
  const itemsDisplaySum = itemBase.reduce((acc, _b, idx) => acc + disp(idx), 0n);
  const totalDisplay = ghs ? o.totalMinor : conv.total;
  const charged = toMoney(o.totalMinor, baseContext(o.placedAt));
  return {
    id: o.id,
    status: o.status,
    placedAt: o.placedAt.toISOString(),
    displayCurrency: o.displayCurrency,
    frozenRate: toMoney(0n, ctx).rate,
    items: o.items.map((i, idx) => ({
      title: i.titleSnapshot,
      qty: i.qty,
      unitPrice: toMoney(i.unitPriceMinor, ctx),
      lineTotal: toMoneyWith(itemBase[idx] ?? 0n, disp(idx), ctx),
    })),
    subtotal: toMoneyWith(o.subtotalMinor, itemsDisplaySum, ctx),
    shipping: toMoneyWith(o.shippingMinor, disp(itemBase.length), ctx),
    total: toMoneyWith(o.totalMinor, totalDisplay, ctx),
    chargedGhs: charged,
    settlementNote: `${toMoneyWith(o.totalMinor, totalDisplay, ctx).formatted} shown. Charged as ${charged.formatted} at the rate when you ordered.`,
    payment: o.payment ? { method: o.payment.method, status: o.payment.status, amount: toMoney(o.payment.amountMinor, ctx) } : null,
    shipments: o.shipments.map((s) => ({ seller: s.seller.name, status: s.status })),
    canCancel: o.shipments.length > 0 && o.shipments.every((s) => s.status === "PROCESSING"),
  };
}

ordersRouter.post("/orders", async (req, res) => {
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
  const shipping = allFree && body.shippingMethod === "standard" ? 0n : SHIPPING_MINOR[body.shippingMethod];
  const ctx = req.currency;
  // Freeze the rate used right now onto the order.
  const frozen = ctx.code === "GHS" ? RATE_SCALE : ctx.rateScaled;

  const gone = items.find((i) => i.variant.product.status !== "ACTIVE" || i.variant.product.seller.status !== "APPROVED");
  if (gone) throw new AppError(409, "PRODUCT_UNAVAILABLE", `${gone.variant.product.title} is no longer available`);

  const platform = await platformBps();

  // A remote Postgres adds latency per statement; the default 5s transaction
  // budget can expire while the nested writes are still in flight.
  const order = await prisma.$transaction(async (tx) => {
    // Emptying the cart first means a double submit cannot order it twice.
    const taken = await tx.cartItem.deleteMany({ where: { id: { in: items.map((i) => i.id) } } });
    if (taken.count !== items.length) throw new AppError(409, "CART_CHANGED", "Your cart changed; check it and try again");
    // Conditional decrement: succeeds only while enough stock is left. Fixed order avoids deadlocks.
    for (const i of [...items].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
      const ok = await tx.productVariant.updateMany({ where: { id: i.variantId, stock: { gte: i.qty } }, data: { stock: { decrement: i.qty } } });
      if (ok.count === 0) throw new AppError(409, "INSUFFICIENT_STOCK", `Not enough stock left for ${i.variant.product.title}`);
      await tx.product.update({ where: { id: i.variant.productId }, data: { soldCount: { increment: i.qty } } });
    }
    const address = await tx.address.create({ data: { ...body.address, userId } });
    const created = await tx.order.create({
      data: {
        userId,
        addressId: address.id,
        status: "PROCESSING",
        subtotalMinor: subtotal,
        shippingMinor: shipping,
        totalMinor: subtotal + shipping,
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
        payment: { create: { method: body.paymentMethod === "momo" ? "MOMO" : "COD", amountMinor: subtotal + shipping } },
      },
      include: orderInclude,
    });
    return created;
  }, { maxWait: 10_000, timeout: 20_000 });
  await bumpFeedVersion();
  res.status(201).json(toOrderPayload(order));
});

ordersRouter.post("/orders/:id/cancel", async (req, res) => {
  const userId = requireUser(req);
  await cancelOrder(param(req, "id"), userId);
  await bumpFeedVersion();
  res.json(toOrderPayload(await prisma.order.findUniqueOrThrow({ where: { id: param(req, "id") }, include: orderInclude })));
});

ordersRouter.get("/orders", async (req, res) => {
  const rows = await prisma.order.findMany({
    where: { userId: requireUser(req) },
    orderBy: { placedAt: "desc" },
    include: orderInclude,
    take: 50,
  });
  res.json({ orders: rows.map(toOrderPayload) });
});

ordersRouter.get("/orders/:id", async (req, res) => {
  const row = await prisma.order.findFirst({
    where: { id: param(req, "id"), userId: requireUser(req) },
    include: orderInclude,
  });
  if (!row) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  res.json(toOrderPayload(row));
});
