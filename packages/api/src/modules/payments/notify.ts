import { METHOD_LABELS } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { sendPaymentConfirmationEmail } from "../../lib/email.js";
import { dec } from "../catalog/products.js";

/**
 * Sends the "payment received" email. Called only by the one request that moved the payment from PENDING to
 * PAID (the guarded update in `settlePayment` lets exactly one caller win), so a duplicate callback, a second
 * poll or a replayed provider result cannot send it twice. It never throws: a mail problem must not undo money.
 */
export async function notifyPaymentConfirmed(orderId: string): Promise<void> {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, user: { select: { email: true } }, payment: { select: { method: true, amountMinor: true } } },
    });
    if (!order?.payment) return;
    await sendPaymentConfirmationEmail({
      to: order.user.email,
      orderNumber: order.id.slice(0, 8).toUpperCase(),
      amount: `GH₵ ${dec(order.payment.amountMinor)}`,
      methodLabel: METHOD_LABELS[order.payment.method] ?? order.payment.method,
      orderId: order.id,
    });
  } catch {
    console.warn(JSON.stringify({ event: "payments.notify_failed", orderId }));
  }
}
