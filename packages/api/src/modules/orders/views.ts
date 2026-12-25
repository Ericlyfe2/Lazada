import type { Prisma } from "@prisma/client";
import type { OrderView } from "@lazaada/shared";

/**
 * Waiting for an online payment. `provider` is set only for methods a payment provider collects; an order paid on delivery
 * also has a PENDING payment, but there is nothing for the customer to pay yet.
 */
const UNPAID: Prisma.OrderWhereInput = {
  status: { in: ["PENDING_PAYMENT", "PROCESSING"] },
  payment: { is: { status: "PENDING", provider: { not: null } } },
};

/** The orders in one of the customer's lists. The caller adds whose orders they are. */
export const ORDER_VIEW_WHERE: Record<OrderView, Prisma.OrderWhereInput> = {
  all: {},
  to_pay: UNPAID,
  processing: { status: { in: ["PENDING_PAYMENT", "PROCESSING"] }, NOT: UNPAID },
  shipped: { status: "SHIPPED" },
  delivered: { status: "DELIVERED" },
  cancelled: { status: "CANCELLED" },
};
