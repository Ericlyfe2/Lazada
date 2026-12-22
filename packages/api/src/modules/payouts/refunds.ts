import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { dec } from "../catalog/products.js";
import { cancelUnsent, TX_BUDGET } from "../orders/fulfilment.js";

export const refundInclude = { payment: true, items: true, shipments: true, refunds: true } as const;
type Row = Prisma.OrderGetPayload<{ include: typeof refundInclude }>;

export const refundedOn = (o: { refunds: { amountMinor: bigint }[] }): bigint => o.refunds.reduce((a, r) => a + r.amountMinor, 0n);

/** What the customer paid for and will not keep, less what already went back. */
export function refundDue(o: Row): bigint {
  if (o.payment?.status !== "PAID") return 0n;
  const dropped = new Set(o.shipments.filter((s) => s.status === "CANCELLED" || s.status === "RETURNED").map((s) => s.sellerId));
  const live = o.shipments.length > dropped.size;
  const kept = live ? o.items.filter((i) => !dropped.has(i.sellerId ?? "")).reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n) + o.shippingMinor + o.taxMinor : 0n;
  const due = o.payment.amountMinor - kept - refundedOn(o);
  return due > 0n ? due : 0n;
}

/**
 * Records money already sent back. With an `amount` it must be exactly what is due for dropped items;
 * without one the admin is refunding the whole order, so everything not yet returned is recorded.
 */
export async function recordRefund(orderId: string, reference: string, adminId: string, amount?: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      // one change per order at a time, so nothing is refunded twice
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id: orderId }, include: refundInclude });
      if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      if (order.payment?.status !== "PAID") {
        throw new AppError(409, amount === undefined ? "STATUS_NOT_ALLOWED" : "NOTHING_DUE", "Only a paid order can be refunded");
      }
      const remaining = order.payment.amountMinor - refundedOn(order);
      const value = amount === undefined ? remaining : refundDue(order);
      if (value <= 0n) throw new AppError(409, "NOTHING_DUE", "Nothing is owed back on this order");
      if (amount !== undefined && dec(value) !== amount) throw new AppError(409, "AMOUNT_CHANGED", `This order is now owed ${dec(value)}; reload and check`);
      await tx.refund.create({ data: { orderId, amountMinor: value, reference, recordedBy: adminId } });
      if (value === remaining) {
        await tx.payment.update({ where: { orderId }, data: { status: "REFUNDED" } });
        await tx.paymentEvent.create({ data: { orderId, status: "REFUNDED", source: "MANUAL", amountMinor: order.payment.amountMinor, reference, recordedBy: adminId } });
        await cancelUnsent(tx, orderId);
      }
    }, TX_BUDGET);
  } catch (e) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") {
      throw new AppError(409, "REFERENCE_USED", "That reference was already used for a refund");
    }
    throw e;
  }
}
