import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";

/**
 * An order paid online leaves its items in the cart until the money is confirmed, so a shopper who stops and goes back
 * still has them. Until then the order points at its cart (`Order.cartId`), which is what this file reads:
 * the stock such an order holds is the shopper's own, and checking out again reuses or replaces the order.
 */
type Tx = Prisma.TransactionClient;

const unpaid = (cartId: string): Prisma.OrderWhereInput => ({ cartId, payment: { status: "PENDING" } });

/** One change to a cart's orders at a time: a double click, or a payment confirmed during a second checkout. */
export async function lockCart(tx: Tx, cartId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM carts WHERE id = ${cartId} FOR UPDATE`;
}

export function unpaidOrders(tx: Tx, cartId: string) {
  return tx.order.findMany({ where: unpaid(cartId), orderBy: { placedAt: "desc" }, include: { items: true, shipments: true, payment: true } });
}

/** Units of each variant that this cart's own unpaid orders took out of stock. */
export async function heldStock(cartId: string): Promise<Map<string, number>> {
  const orders = await unpaidOrders(prisma, cartId);
  const held = new Map<string, number>();
  for (const o of orders) {
    const live = new Set(o.shipments.filter((s) => s.status === "PROCESSING").map((s) => s.sellerId));
    for (const i of o.items) {
      if (i.variantId && live.has(i.sellerId ?? "")) held.set(i.variantId, (held.get(i.variantId) ?? 0) + i.qty);
    }
  }
  return held;
}

/**
 * The order is being marked paid: its items leave the cart. Only what was bought goes, so more of the same item added since stays.
 * Call it before changing the payment, in the same transaction, so a checkout on this cart waits for it (and never the other way round).
 */
export async function takePaidItems(tx: Tx, orderId: string): Promise<() => Promise<void>> {
  const { cartId } = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { cartId: true } });
  if (!cartId) return async () => undefined;
  await lockCart(tx, cartId);
  return async () => {
    const items = await tx.orderItem.findMany({ where: { orderId, variantId: { not: null } } });
    for (const i of items) {
      const line = { cartId, variantId: i.variantId! };
      await tx.cartItem.updateMany({ where: line, data: { qty: { decrement: i.qty } } });
      await tx.cartItem.deleteMany({ where: { ...line, qty: { lte: 0 } } });
    }
    await tx.order.update({ where: { id: orderId }, data: { cartId: null } });
  };
}

/** The shopper took items out. An unpaid order with nothing left in the cart is on its own now: it waits in My orders. */
export async function releaseEmptied(cartId: string): Promise<void> {
  const inCart = (await prisma.cartItem.findMany({ where: { cartId }, select: { variantId: true } })).map((i) => i.variantId);
  await prisma.order.updateMany({ where: { ...unpaid(cartId), items: { none: { variantId: { in: inCart } } } }, data: { cartId: null } });
}
