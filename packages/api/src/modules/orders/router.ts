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

export const ordersRouter = Router();


type OrderRow = Prisma.OrderGetPayload<{ include: { items: true } }>;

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
  };
}

ordersRouter.post("/orders", async (req, res) => {
  const userId = requireUser(req);
  const body = parse(orderCreateSchema, req.body);
  const cart = await prisma.cart.findFirst({ where: { userId } });
  const items = cart
    ? await prisma.cartItem.findMany({ where: { cartId: cart.id }, include: { variant: { include: { product: true } } } })
    : [];
  if (!cart || items.length === 0) throw new AppError(409, "CART_EMPTY", "Your cart is empty");

  const subtotal = items.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n);
  const allFree = items.every((i) => i.variant.product.freeShipping);
  const shipping = allFree && body.shippingMethod === "standard" ? 0n : SHIPPING_MINOR[body.shippingMethod];
  const ctx = req.currency;
  // Freeze the rate used right now onto the order.
  const frozen = ctx.code === "GHS" ? RATE_SCALE : ctx.rateScaled;

  const order = await prisma.$transaction(async (tx) => {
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
          })),
        },
      },
      include: { items: true },
    });
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    return created;
  });
  res.status(201).json(toOrderPayload(order));
});

ordersRouter.get("/orders", async (req, res) => {
  const rows = await prisma.order.findMany({
    where: { userId: requireUser(req) },
    orderBy: { placedAt: "desc" },
    include: { items: true },
    take: 50,
  });
  res.json({ orders: rows.map(toOrderPayload) });
});

ordersRouter.get("/orders/:id", async (req, res) => {
  const row = await prisma.order.findFirst({
    where: { id: param(req, "id"), userId: requireUser(req) },
    include: { items: true },
  });
  if (!row) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  res.json(toOrderPayload(row));
});
