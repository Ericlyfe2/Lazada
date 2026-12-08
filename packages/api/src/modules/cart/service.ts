import type { Request, Response } from "express";
import { SHIPPING_LABEL, SHIPPING_MINOR, baseContext, convertCart, convertMinor, toMoney, toMoneyWith, type CartPayload, type RateContext, type ShippingMethod } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { toSeller } from "../products/mapper.js";
import { randomUUID } from "node:crypto";

const SID = "sid";

function sessionId(req: Request): string | undefined {
  const v = (req.signedCookies as Record<string, unknown> | undefined)?.[SID];
  return typeof v === "string" ? v : undefined;
}

export async function getOrCreateCart(req: Request, res: Response) {
  if (req.userId) {
    const existing = await prisma.cart.findFirst({ where: { userId: req.userId } });
    return existing ?? prisma.cart.create({ data: { userId: req.userId } });
  }
  const sid = sessionId(req);
  if (sid) {
    const existing = await prisma.cart.findUnique({ where: { sessionId: sid } });
    if (existing) return existing;
  }
  const newSid = randomUUID();
  res.cookie(SID, newSid, {
    httpOnly: true,
    signed: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    maxAge: 30 * 86_400_000,
  });
  return prisma.cart.create({ data: { sessionId: newSid } });
}

/** On login/register: fold the guest cart into the user's cart. */
export async function mergeGuestCart(req: Request, res: Response, userId: string): Promise<void> {
  const sid = sessionId(req);
  if (!sid) return;
  const guest = await prisma.cart.findUnique({ where: { sessionId: sid }, include: { items: true } });
  if (!guest) return;
  const target =
    (await prisma.cart.findFirst({ where: { userId } })) ?? (await prisma.cart.create({ data: { userId } }));
  for (const item of guest.items) {
    const key = { cartId_variantId: { cartId: target.id, variantId: item.variantId } };
    const [variant, mine] = await Promise.all([
      prisma.productVariant.findUnique({ where: { id: item.variantId }, select: { stock: true } }),
      prisma.cartItem.findUnique({ where: key, select: { qty: true } }),
    ]);
    // never more than is in stock; a sold-out line is left as it was
    const qty = Math.min((mine?.qty ?? 0) + item.qty, variant?.stock ?? 0);
    if (qty > 0) {
      await prisma.cartItem.upsert({
        where: key,
        update: { qty },
        create: { cartId: target.id, variantId: item.variantId, qty, unitPriceMinor: item.unitPriceMinor },
      });
    }
  }
  await prisma.cart.delete({ where: { id: guest.id } });
  res.clearCookie(SID);
}

export async function buildCartPayload(cartId: string, ctx: RateContext & { stale: boolean }): Promise<CartPayload> {
  const items = await prisma.cartItem.findMany({
    where: { cartId },
    orderBy: { id: "asc" },
    include: { variant: { include: { product: { include: { seller: true, images: { orderBy: { sort: "asc" }, take: 1 } } } } } },
  });
  // the cart shows today's price, which is what an order will charge
  for (const i of items) {
    const now = i.variant.product.priceMinor + i.variant.priceDeltaMinor;
    if (i.unitPriceMinor !== now) {
      await prisma.cartItem.updateMany({ where: { id: i.id }, data: { unitPriceMinor: now } });
      i.unitPriceMinor = now;
    }
  }
  const baseLines = items.map((i) => i.unitPriceMinor * BigInt(i.qty));
  const converted = convertCart(baseLines, ctx.rateScaled);
  const lineMoney = items.map((_, idx) =>
    toMoneyWith(baseLines[idx] ?? 0n, ctx.code === "GHS" ? (baseLines[idx] ?? 0n) : (converted.lines[idx] ?? 0n), ctx),
  );
  const baseTotal = baseLines.reduce((a, b) => a + b, 0n);
  const groups = new Map<string, CartPayload["groups"][number]>();
  items.forEach((i, idx) => {
    const p = i.variant.product;
    const group = groups.get(p.sellerId) ?? { seller: toSeller(p.seller), items: [] };
    group.items.push({
      id: i.id,
      productId: p.id,
      variantId: i.variantId,
      title: p.title,
      variantName: i.variant.name,
      imageUrl: p.images[0]?.url ?? null,
      qty: i.qty,
      unitPrice: toMoney(i.unitPriceMinor, ctx),
      lineTotal: lineMoney[idx] as CartPayload["groups"][number]["items"][number]["lineTotal"],
    });
    groups.set(p.sellerId, group);
  });
  const allFree = items.length > 0 && items.every((i) => i.variant.product.freeShipping);
  const shippingOptions = ((["standard", "express"] as const)).map((method: ShippingMethod) => {
    const shipBase = method === "standard" && allFree ? 0n : SHIPPING_MINOR[method];
    const conv = convertCart([...baseLines, shipBase], ctx.rateScaled);
    const shipDisp = ctx.code === "GHS" ? shipBase : (conv.lines[baseLines.length] ?? 0n);
    const totalBase = baseTotal + shipBase;
    return {
      method,
      label: SHIPPING_LABEL[method],
      shipping: toMoneyWith(shipBase, shipDisp, ctx),
      total: toMoneyWith(totalBase, ctx.code === "GHS" ? totalBase : conv.total, ctx),
      chargedGhs: toMoney(totalBase, baseContext(new Date())),
    };
  });
  return {
    groups: [...groups.values()],
    itemCount: items.reduce((n, i) => n + i.qty, 0),
    shippingOptions,
    subtotal: toMoneyWith(baseTotal, ctx.code === "GHS" ? baseTotal : converted.total, ctx),
    rateStale: ctx.stale,
  };
}

export async function addItem(cartId: string, input: { variantId?: string | undefined; productId?: string | undefined; qty: number }) {
  const variant = input.variantId
    ? await prisma.productVariant.findUnique({ where: { id: input.variantId }, include: { product: { include: { seller: true } } } })
    : await prisma.productVariant.findFirst({ where: { productId: input.productId ?? "" }, orderBy: { sku: "asc" }, include: { product: { include: { seller: true } } } });
  if (!variant || variant.product.status !== "ACTIVE" || variant.product.seller.status !== "APPROVED") throw new AppError(404, "VARIANT_NOT_FOUND", "Product not available");
  const inCart = await prisma.cartItem.findUnique({ where: { cartId_variantId: { cartId, variantId: variant.id } } });
  assertStock(variant.stock, (inCart?.qty ?? 0) + input.qty);
  const unit = variant.product.priceMinor + variant.priceDeltaMinor;
  await prisma.cartItem.upsert({
    where: { cartId_variantId: { cartId, variantId: variant.id } },
    update: { qty: { increment: input.qty } },
    create: { cartId, variantId: variant.id, qty: input.qty, unitPriceMinor: unit },
  });
}

export function assertStock(stock: number, wanted: number): void {
  if (wanted > stock) throw new AppError(409, "INSUFFICIENT_STOCK", stock > 0 ? `Only ${stock} left in stock` : "Out of stock");
}

export { convertMinor };
