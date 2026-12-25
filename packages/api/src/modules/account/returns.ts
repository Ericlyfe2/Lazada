/**
 * Returns as the customer sees them. A request is a support conversation about the order, so staff answer it in the inbox they
 * already use. Nothing here changes an order, a parcel, stock or money: a shop marks a parcel as returned and staff record a
 * refund, each through the checks that already guard those steps.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { baseContext, RETURN_REASON_LABELS, toMoney, type MyReturnsPayload, type ReturnReason, type SupportStatus } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { lockOrder } from "../orders/fulfilment.js";
import { linkInclude, photoOf } from "../products/mapper.js";
import { startConversation } from "../support/service.js";

const OPEN = { category: "REFUNDS", status: { notIn: ["RESOLVED", "CLOSED"] } } satisfies Prisma.SupportTicketWhereInput;

export const openReturnCount = (userId: string): Promise<number> => prisma.supportTicket.count({ where: { userId, orderId: { not: null }, ...OPEN } });

export async function myReturns(userId: string): Promise<MyReturnsPayload> {
  const [tickets, delivered, returned, refunds] = await Promise.all([
    prisma.supportTicket.findMany({ where: { userId, category: "REFUNDS", orderId: { not: null } }, orderBy: { createdAt: "desc" }, take: 50 }),
    prisma.order.findMany({
      where: { userId, shipments: { some: { status: "DELIVERED" } } },
      orderBy: { placedAt: "desc" },
      take: 50,
      include: { shipments: true, items: { include: { product: { select: linkInclude } } } },
    }),
    prisma.shipment.findMany({ where: { status: "RETURNED", order: { userId } }, orderBy: { updatedAt: "desc" }, take: 50, include: { seller: { select: { name: true } } } }),
    prisma.refund.findMany({ where: { order: { userId } }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  const isOpen = (status: string) => status !== "RESOLVED" && status !== "CLOSED";
  const asked = new Set(tickets.filter((t) => isOpen(t.status)).map((t) => t.orderId));
  return {
    eligible: delivered.filter((o) => !asked.has(o.id)).map((o) => {
      const arrived = new Set(o.shipments.filter((s) => s.status === "DELIVERED").map((s) => s.sellerId));
      return { orderId: o.id, placedAt: o.placedAt.toISOString(), items: o.items.filter((i) => arrived.has(i.sellerId ?? "")).map((i) => ({ title: i.titleSnapshot, imageUrl: photoOf(i.product) })) };
    }),
    requests: tickets.map((t) => ({
      conversationId: t.id, reference: t.reference, orderId: t.orderId!, status: (t.status === "ANSWERED" ? "WAITING_CUSTOMER" : t.status) as SupportStatus,
      createdAt: t.createdAt.toISOString(), lastActivityAt: t.lastActivityAt.toISOString(),
    })),
    returned: returned.map((s) => ({ orderId: s.orderId, seller: s.seller.name, at: s.updatedAt.toISOString() })),
    refunds: refunds.map((r) => ({ id: r.id, orderId: r.orderId, amount: toMoney(r.amountMinor, baseContext(r.createdAt)), at: r.createdAt.toISOString() })),
  };
}

/** Asks support to take a delivered order back. One request per order can be open at a time. */
export async function requestReturn(userId: string, orderId: string, input: { reason: ReturnReason; details: string }): Promise<{ conversationId: string; reference: string }> {
  const order = await prisma.order.findFirst({ where: { id: orderId, userId }, include: { items: true, shipments: true } });
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  const arrived = new Set(order.shipments.filter((s) => s.status === "DELIVERED").map((s) => s.sellerId));
  if (arrived.size === 0) throw new AppError(409, "NOT_DELIVERED", "You can ask for a return after something from this order has been delivered.");
  const number = order.id.slice(0, 8).toUpperCase();
  const items = order.items.filter((i) => arrived.has(i.sellerId ?? "")).map((i) => `${i.qty} x ${i.titleSnapshot}`).join("\n");
  const head = `Return request for order ${number}\nReason: ${RETURN_REASON_LABELS[input.reason]}\nDelivered items:\n${items}`.slice(0, 1900);
  const { thread, ticketId } = await startConversation(
    userId,
    { category: "REFUNDS", subject: `Return request: order ${number}`, body: `${head}\n\n${input.details}`, orderId, clientId: randomUUID() },
    async (tx) => {
      // the order's lock makes two requests sent together wait for each other
      await lockOrder(tx, orderId);
      if (await tx.supportTicket.findFirst({ where: { userId, orderId, ...OPEN }, select: { id: true } })) {
        throw new AppError(409, "RETURN_OPEN", "You already have a return request open for this order.");
      }
    },
  );
  return { conversationId: ticketId, reference: thread.conversation.reference };
}
