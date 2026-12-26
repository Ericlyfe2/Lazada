import type { Request, Response } from "express";
import { BASE_CURRENCY, CHECKOUT_TAX_MINOR, SHIPPING_LABEL, SHIPPING_MINOR, baseContext, convertCart, convertMinor, toMoney, toMoneyWith, type CartAvailability, type CartPayload, type RateContext, type ShippingMethod } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { toSeller } from "../products/mapper.js";
import { randomUUID } from "node:crypto";
import { heldStock } from "./unpaidOrders.js";
import { checkVoucher } from "../vouchers/service.js";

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
  const held = await heldStock(target.id);
  for (const item of guest.items) {
    const key = { cartId_variantId: { cartId: target.id, variantId: item.variantId } };
    const [variant, mine] = await Promise.all([
      prisma.productVariant.findUnique({ where: { id: item.variantId }, select: { stock: true } }),
      prisma.cartItem.findUnique({ where: key, select: { qty: true } }),
    ]);
    // never more than is in stock; a sold-out line is left as it was
    const qty = Math.min((mine?.qty ?? 0) + item.qty, (variant?.stock ?? 0) + (held.get(item.variantId) ?? 0));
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

/** `voucher`: the one picked at checkout, and by whom. Its discount is in the totals only if they could place the order with it now. */
export async function buildCartPayload(cartId: string, ctx: RateContext & { stale: boolean }, voucher?: { id: string; userId: string | undefined }): Promise<CartPayload> {
  const items = await prisma.cartItem.findMany({
    where: { cartId },
    orderBy: { id: "asc" },
    include: { variant: { include: { product: { include: { seller: true, images: { orderBy: { sort: "asc" }, take: 1 }, variants: { orderBy: { sku: "asc" }, select: { id: true, name: true, stock: true } } } } } } },
  });
  // What this shopper's own unpaid order holds is still theirs to buy.
  const held = await heldStock(cartId);
  const stockFor = (v: { id: string; stock: number }): number => v.stock + (held.get(v.id) ?? 0);
  // The cart shows today's price, which is what an order will charge. When it differs from the price the shopper saw
  // when adding it, the old price is reported until they accept it (POST /cart/accept-prices) or placing the order does.
  const previous = new Map<string, bigint>();
  for (const i of items) {
    const now = i.variant.product.priceMinor + i.variant.priceDeltaMinor;
    if (i.unitPriceMinor !== now) {
      previous.set(i.id, i.unitPriceMinor);
      i.unitPriceMinor = now;
    }
  }
  const baseLines = items.map((i) => i.unitPriceMinor * BigInt(i.qty));
  const converted = convertCart(baseLines, ctx.rateScaled);
  const lineMoney = items.map((_, idx) =>
    toMoneyWith(baseLines[idx] ?? 0n, ctx.code === BASE_CURRENCY ? (baseLines[idx] ?? 0n) : (converted.lines[idx] ?? 0n), ctx),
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
      ...(previous.has(i.id) ? { previousUnitPrice: toMoney(previous.get(i.id)!, ctx) } : {}),
      lineTotal: lineMoney[idx] as CartPayload["groups"][number]["items"][number]["lineTotal"],
      stock: stockFor(i.variant),
      availability: availabilityOf(i.qty, stockFor(i.variant), p.status, p.seller.status),
      variants: p.variants.map((v) => ({ ...v, stock: stockFor(v) })),
    });
    groups.set(p.sellerId, group);
  });
  const allFree = items.length > 0 && items.every((i) => i.variant.product.freeShipping);
  // Real shipping quotes for sourced products: when every line is sourced and every variant has a real quoted shipping
  // cost on an active supplier offer, use the sum of those quotes instead of the flat SHIPPING_MINOR constant.
  const sourcedQuote = await (async (): Promise<bigint | null> => {
    if (items.length === 0) return null;
    if (!items.every((i) => i.variant.product.source === "SOURCED")) return null;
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
  const check = !voucher ? null
    : !voucher.userId ? { ok: false as const, message: "Sign in to use a voucher." }
    : await checkVoucher(prisma, { userId: voucher.userId, voucherId: voucher.id, subtotalMinor: baseTotal, cartId }, ctx);
  const discount = check?.ok ? check.voucher.discountMinor : 0n;
  const EXPRESS_UPLIFT = SHIPPING_MINOR.express - SHIPPING_MINOR.standard;
  const shippingOptions = ((["standard", "express"] as const)).map((method: ShippingMethod) => {
    let shipBase: bigint;
    if (method === "standard" && allFree) shipBase = 0n;
    else if (sourcedQuote !== null) shipBase = method === "standard" ? sourcedQuote : sourcedQuote + EXPRESS_UPLIFT;
    else shipBase = SHIPPING_MINOR[method];
    const conv = convertCart([...baseLines, shipBase, CHECKOUT_TAX_MINOR], ctx.rateScaled);
    const shipDisp = ctx.code === BASE_CURRENCY ? shipBase : (conv.lines[baseLines.length] ?? 0n);
    const taxDisp = ctx.code === BASE_CURRENCY ? CHECKOUT_TAX_MINOR : (conv.lines[baseLines.length + 1] ?? 0n);
    const totalBase = baseTotal + shipBase + CHECKOUT_TAX_MINOR - discount;
    const totalDisp = ctx.code === BASE_CURRENCY ? totalBase : convertMinor(totalBase, ctx.rateScaled);
    // the same sum as on the placed order: what the parts come to, less the total
    const discountDisp = discount === 0n ? 0n : ctx.code === BASE_CURRENCY ? discount : conv.total - totalDisp;
    return {
      method,
      label: SHIPPING_LABEL[method],
      shipping: toMoneyWith(shipBase, shipDisp, ctx),
      tax: toMoneyWith(CHECKOUT_TAX_MINOR, taxDisp, ctx),
      discount: toMoneyWith(discount, discountDisp, ctx),
      total: toMoneyWith(totalBase, totalDisp, ctx),
      charged: toMoney(totalBase, baseContext(new Date())),
    };
  });
  return {
    groups: [...groups.values()],
    itemCount: items.reduce((n, i) => n + i.qty, 0),
    blockedCount: items.filter((i) => BLOCKING.has(availabilityOf(i.qty, stockFor(i.variant), i.variant.product.status, i.variant.product.seller.status))).length,
    shippingOptions,
    subtotal: toMoneyWith(baseTotal, ctx.code === BASE_CURRENCY ? baseTotal : converted.total, ctx),
    voucher: voucher ? { id: voucher.id, problem: check && !check.ok ? check.message : null } : null,
    rateStale: ctx.stale,
  };
}

export async function acceptPrices(cartId: string): Promise<void> {
  const items = await prisma.cartItem.findMany({ where: { cartId }, include: { variant: { include: { product: { select: { priceMinor: true } } } } } });
  for (const i of items) {
    const now = i.variant.product.priceMinor + i.variant.priceDeltaMinor;
    if (i.unitPriceMinor !== now) await prisma.cartItem.updateMany({ where: { id: i.id }, data: { unitPriceMinor: now } });
  }
}

export async function addItem(cartId: string, input: { variantId?: string | undefined; productId?: string | undefined; qty: number }) {
  const variant = input.variantId
    ? await prisma.productVariant.findUnique({ where: { id: input.variantId }, include: { product: { include: { seller: true } } } })
    : await prisma.productVariant.findFirst({ where: { productId: input.productId ?? "" }, orderBy: { sku: "asc" }, include: { product: { include: { seller: true } } } });
  if (!variant || variant.product.status !== "ACTIVE" || variant.product.seller.status !== "APPROVED") throw new AppError(404, "VARIANT_NOT_FOUND", "Product not available");
  const inCart = await prisma.cartItem.findUnique({ where: { cartId_variantId: { cartId, variantId: variant.id } } });
  assertStock(variant.stock + ((await heldStock(cartId)).get(variant.id) ?? 0), (inCart?.qty ?? 0) + input.qty);
  const unit = variant.product.priceMinor + variant.priceDeltaMinor;
  await prisma.cartItem.upsert({
    where: { cartId_variantId: { cartId, variantId: variant.id } },
    update: { qty: { increment: input.qty } },
    create: { cartId, variantId: variant.id, qty: input.qty, unitPriceMinor: unit },
  });
}

const BLOCKING = new Set<CartAvailability>(["INSUFFICIENT", "OUT_OF_STOCK", "UNAVAILABLE"]);
/** A line is "low" when 5 or fewer remain; it is only informational and never blocks checkout. */
const LOW_STOCK = 5;

export function availabilityOf(qty: number, stock: number, productStatus: string, sellerStatus: string): CartAvailability {
  if (productStatus !== "ACTIVE" || sellerStatus !== "APPROVED") return "UNAVAILABLE";
  if (stock <= 0) return "OUT_OF_STOCK";
  if (qty > stock) return "INSUFFICIENT";
  return stock <= LOW_STOCK ? "LOW" : "OK";
}

/** Moves a cart line to another variant of the same product, merging into an existing line if there is one. */
export async function changeVariant(cartId: string, itemId: string, variantId: string): Promise<void> {
  const item = await prisma.cartItem.findFirst({ where: { id: itemId, cartId }, include: { variant: true } });
  if (!item) throw new AppError(404, "CART_ITEM_NOT_FOUND", "Cart item not found");
  if (item.variantId === variantId) return;
  const target = await prisma.productVariant.findUnique({ where: { id: variantId }, include: { product: { include: { seller: true } } } });
  // only another option of the same, still-for-sale product
  if (!target || target.productId !== item.variant.productId || target.product.status !== "ACTIVE" || target.product.seller.status !== "APPROVED") {
    throw new AppError(404, "VARIANT_NOT_FOUND", "That option is not available");
  }
  const existing = await prisma.cartItem.findUnique({ where: { cartId_variantId: { cartId, variantId } } });
  const qty = item.qty + (existing?.qty ?? 0);
  assertStock(target.stock + ((await heldStock(cartId)).get(target.id) ?? 0), qty);
  const unit = target.product.priceMinor + target.priceDeltaMinor;
  await prisma.$transaction(async (tx) => {
    if (existing) {
      await tx.cartItem.update({ where: { id: existing.id }, data: { qty, unitPriceMinor: unit } });
      await tx.cartItem.delete({ where: { id: item.id } });
    } else {
      await tx.cartItem.update({ where: { id: item.id }, data: { variantId, unitPriceMinor: unit } });
    }
  });
}

export function assertStock(stock: number, wanted: number): void {
  if (wanted > stock) throw new AppError(409, "INSUFFICIENT_STOCK", stock > 0 ? `Only ${stock} left in stock` : "Out of stock");
}

export { convertMinor };
