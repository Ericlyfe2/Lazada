import { isOnlineMethod, type OrderPayload } from "@lazaada/shared";

/** An online order nobody has paid for yet. The shop calls it PROCESSING, because its stock is already held; the customer has a payment to make. */
export const waitingForPayment = (o: OrderPayload): boolean =>
  o.payment?.status === "PENDING" && isOnlineMethod(o.payment.method) && ["PENDING_PAYMENT", "PROCESSING"].includes(o.status);
