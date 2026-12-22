import type { OrderStatus, Prisma } from "@prisma/client";
import { PAYMENT_PROVIDERS } from "@lazaada/shared";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";

type Tx = Prisma.TransactionClient;

/** A remote Postgres adds latency to every statement; the 5 s default can run out mid-change. */
export const TX_BUDGET = { maxWait: 10_000, timeout: 20_000 } as const;

/** Methods collected online by a provider, as opposed to by the rider on delivery. */
const ONLINE_METHODS = new Set<string>(PAYMENT_PROVIDERS);

const NEXT: Partial<Record<OrderStatus, OrderStatus[]>> = {
  PROCESSING: ["SHIPPED", "CANCELLED"],
  SHIPPED: ["DELIVERED", "RETURNED"],
  DELIVERED: ["RETURNED"],
};

/** The order's status is whatever its slowest live shipment says. */
export function orderStatus(shipments: OrderStatus[]): OrderStatus {
  const live = shipments.filter((s) => s !== "CANCELLED");
  if (live.length === 0) return "CANCELLED";
  if (live.every((s) => s === "RETURNED")) return "RETURNED";
  if (live.every((s) => s === "DELIVERED" || s === "RETURNED")) return "DELIVERED";
  if (live.every((s) => s !== "PROCESSING")) return "SHIPPED";
  return "PROCESSING";
}

async function restock(tx: Tx, orderId: string, sellerId: string): Promise<void> {
  const items = await tx.orderItem.findMany({ where: { orderId, sellerId } });
  for (const i of items) {
    // updateMany: the variant may have been removed since the order
    if (i.variantId) await tx.productVariant.updateMany({ where: { id: i.variantId }, data: { stock: { increment: i.qty } } });
    await tx.product.updateMany({ where: { id: i.productId, soldCount: { gte: i.qty } }, data: { soldCount: { decrement: i.qty } } });
  }
}

/** Brings the order status and the amount still due into line with its shipments. */
async function settle(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { shipments: true, items: true, payment: true } });
  const status = orderStatus(order.shipments.map((s) => s.status));
  await tx.order.update({ where: { id: orderId }, data: { status } });
  if (order.payment?.status !== "PENDING") return; // money already taken is only changed by a refund
  const dropped = new Set(order.shipments.filter((s) => s.status === "CANCELLED" || s.status === "RETURNED").map((s) => s.sellerId));
  const kept = order.items.filter((i) => !dropped.has(i.sellerId ?? ""));
  const due = kept.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n);
  await tx.payment.update({
    where: { orderId },
    data: kept.length === 0 ? { status: "VOID", amountMinor: 0n } : { amountMinor: due + order.shippingMinor + order.taxMinor },
  });
}

async function move(tx: Tx, shipment: { id: string; orderId: string; sellerId: string; status: OrderStatus }, to: OrderStatus) {
  if (!NEXT[shipment.status]?.includes(to)) {
    throw new AppError(409, "STATUS_NOT_ALLOWED", `A ${shipment.status.toLowerCase()} shipment cannot become ${to.toLowerCase()}`);
  }
  if (to === "SHIPPED") {
    const payment = await tx.payment.findUnique({ where: { orderId: shipment.orderId }, select: { status: true, method: true, verified: true } });
    if (payment?.status === "REFUNDED") {
      throw new AppError(409, "STATUS_NOT_ALLOWED", "This order was refunded; cancel the shipment instead of sending it");
    }
    // A wallet or Flashcoin order is only fulfilled once the provider has verified the money.
    // Pay-on-delivery orders (MOMO / COD) are collected by the rider, so they are not gated.
    if (payment && ONLINE_METHODS.has(payment.method) && !(payment.status === "PAID" && payment.verified)) {
      throw new AppError(409, "PAYMENT_NOT_VERIFIED", "This order has not been paid yet. Wait for the verified payment before sending it.");
    }
  }
  // Conditional on the old status, so two requests cannot both restock.
  const changed = await tx.shipment.updateMany({ where: { id: shipment.id, status: shipment.status }, data: { status: to } });
  if (changed.count === 0) throw new AppError(409, "STATUS_NOT_ALLOWED", "This shipment was just updated; reload and try again");
  if (to === "CANCELLED" || to === "RETURNED") await restock(tx, shipment.orderId, shipment.sellerId);
}

/**
 * The same change as part of a larger transaction (a delivery step moves its shipment with it).
 * The caller holds the order lock, taken with `lockOrder`.
 */
export async function advanceShipment(tx: Tx, shipmentId: string, to: OrderStatus): Promise<void> {
  const shipment = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId } });
  await move(tx, shipment, to);
  await settle(tx, shipment.orderId);
}

/** `sellerId` limits the change to that seller's own shipment. */
export async function setShipmentStatus(id: string, to: OrderStatus, sellerId?: string): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const shipment = await tx.shipment.findFirst({ where: { id, ...(sellerId ? { sellerId } : {}) } });
    if (!shipment) throw new AppError(404, "SHIPMENT_NOT_FOUND", "Shipment not found");
    await lockOrder(tx, shipment.orderId);
    await move(tx, shipment, to);
    await settle(tx, shipment.orderId);
    return shipment.orderId;
  }, TX_BUDGET);
}

/**
 * A whole order was refunded: whatever has not been sent never will be, so its stock goes back on sale
 * and the order stops reading "processing". Sent or delivered shipments are left for someone to return.
 * The caller holds the order lock.
 */
export async function cancelUnsent(tx: Tx, orderId: string): Promise<void> {
  const unsent = await tx.shipment.findMany({ where: { orderId, status: "PROCESSING" } });
  if (unsent.length === 0) return;
  for (const s of unsent) await move(tx, s, "CANCELLED");
  await settle(tx, orderId);
}

/** Shopper cancel: only while nothing has been sent. */
export async function cancelOrder(orderId: string, userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (!(await tx.order.findFirst({ where: { id: orderId, userId }, select: { id: true } }))) {
      throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    }
    await lockOrder(tx, orderId);
    const shipments = await tx.shipment.findMany({ where: { orderId } });
    if (shipments.length === 0 || shipments.some((s) => s.status !== "PROCESSING")) {
      throw new AppError(409, "CANNOT_CANCEL", "This order can no longer be cancelled");
    }
    // A prompt that is still open could be approved a moment later. Cancelling now would put the stock back on sale and
    // then collect money for an order that no longer exists, so the shopper waits for the payment to settle or expire.
    const live = await tx.paymentAttempt.count({ where: { orderId, status: { in: ["CREATED", "REQUIRES_ACTION", "PENDING", "UNDER_REVIEW"] } } });
    if (live > 0) {
      throw new AppError(409, "PAYMENT_IN_PROGRESS", "A payment for this order is still in progress. Wait for it to finish or expire, then cancel.");
    }
    for (const s of shipments) await move(tx, s, "CANCELLED");
    await settle(tx, orderId);
  }, TX_BUDGET);
}

/**
 * Puts an unpaid online order back on sale, and only when the order still has
 * nothing paid, nothing in flight and nothing sent. An open or successful payment attempt always wins: if the
 * customer might still be paying, or already paid, the order is left alone.
 */
export async function releaseUnpaidOrder(orderId: string): Promise<boolean> {
  return prisma.$transaction((tx) => releaseUnpaid(tx, orderId), TX_BUDGET);
}

/** The same as part of a larger transaction: a new checkout replacing the shopper's earlier unpaid order. */
export async function releaseUnpaid(tx: Tx, orderId: string): Promise<boolean> {
  await lockOrder(tx, orderId);
  const payment = await tx.payment.findUnique({ where: { orderId }, select: { status: true, method: true } });
  if (!payment || payment.status !== "PENDING" || !ONLINE_METHODS.has(payment.method)) return false;
  const inFlight = await tx.paymentAttempt.count({
    where: { orderId, status: { in: ["CREATED", "REQUIRES_ACTION", "PENDING", "UNDER_REVIEW", "SUCCEEDED"] } },
  });
  if (inFlight > 0) return false;
  const shipments = await tx.shipment.findMany({ where: { orderId } });
  if (shipments.length === 0 || shipments.some((s) => s.status !== "PROCESSING")) return false;
  for (const s of shipments) await move(tx, s, "CANCELLED");
  await settle(tx, orderId);
  return true;
}

/** Serialises changes to one order, so its status and amount due are computed from settled shipments. */
export async function lockOrder(tx: Tx, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
}
