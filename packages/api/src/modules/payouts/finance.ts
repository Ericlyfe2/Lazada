import type { Finance } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { dec } from "../catalog/products.js";
import { keptDiscount } from "../orders/due.js";
import { refundDue, refundInclude } from "./refunds.js";
import { balance, platformBps, signed } from "./service.js";

/** Where the money is: per successful sale, per shop and in total. */
export async function finance(): Promise<Finance> {
  // ponytail: reads every shipment; move the sums into SQL when there are many thousands
  const [shipments, sellers, payouts, payments, platform, paidOrders, refunds] = await Promise.all([
    prisma.shipment.findMany({ orderBy: { order: { placedAt: "desc" } }, include: { seller: { select: { name: true } }, order: { include: { payment: true, items: true, shipments: { select: { sellerId: true, status: true } } } } } }),
    prisma.seller.findMany({ where: { OR: [{ shipments: { some: {} } }, { payouts: { some: {} } }] }, orderBy: { name: "asc" } }),
    prisma.payout.groupBy({ by: ["sellerId"], _sum: { amountMinor: true } }),
    prisma.payment.groupBy({ by: ["verified"], where: { status: "PAID" }, _sum: { amountMinor: true } }),
    platformBps(),
    prisma.order.findMany({ where: { payment: { status: "PAID" } }, include: refundInclude }),
    prisma.refund.aggregate({ _sum: { amountMinor: true } }),
  ]);

  let commission = 0n;
  let sellerShare = 0n;
  const toRefund = paidOrders.reduce((a, o) => a + refundDue(o), 0n);
  const sales: Finance["sales"] = [];
  const delivery = new Map<string, bigint>();
  const tax = new Map<string, bigint>();
  const vouchers = new Map<string, bigint>();
  for (const s of shipments) {
    if (s.order.payment?.status !== "PAID") continue;
    const items = s.order.items.filter((i) => i.sellerId === s.sellerId).reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n);
    if (s.status !== "DELIVERED") continue;
    commission += s.commissionMinor;
    sellerShare += items - s.commissionMinor;
    delivery.set(s.orderId, s.order.shippingMinor);
    tax.set(s.orderId, s.order.taxMinor);
    vouchers.set(s.orderId, keptDiscount(s.order));
    if (sales.length < 100) {
      sales.push({
        shipmentId: s.id, orderId: s.orderId, seller: s.seller.name, placedAt: s.order.placedAt.toISOString(),
        items: dec(items), commissionPercent: s.commissionBps / 100, commission: dec(s.commissionMinor),
        sellerShare: dec(items - s.commissionMinor), verified: s.order.payment.verified,
      });
    }
  }

  let outstanding = 0n;
  const shops: Finance["shops"] = [];
  for (const shop of sellers) {
    const b = await balance(prisma, shop.id);
    if (b.owedMinor > 0n) outstanding += b.owedMinor;
    shops.push({
      sellerId: shop.id, seller: shop.name, ownPercent: shop.commissionBps === null ? null : shop.commissionBps / 100,
      outstanding: signed(b.owedMinor), waiting: dec(b.waitingMinor),
      paidOut: dec(payouts.find((p) => p.sellerId === shop.id)?._sum.amountMinor ?? 0n),
    });
  }

  const collected = (verified?: boolean) =>
    payments.filter((p) => verified === undefined || p.verified === verified).reduce((a, p) => a + (p._sum.amountMinor ?? 0n), 0n);
  return {
    commissionPercent: platform / 100,
    totals: {
      collected: dec(collected()),
      collectedVerified: dec(collected(true)),
      commissionEarned: dec(commission),
      deliveryFees: dec([...delivery.values()].reduce((a, b) => a + b, 0n)),
      tax: dec([...tax.values()].reduce((a, b) => a + b, 0n)),
      vouchers: dec([...vouchers.values()].reduce((a, b) => a + b, 0n)),
      sellerShare: dec(sellerShare),
      paidOut: dec(payouts.reduce((a, p) => a + (p._sum.amountMinor ?? 0n), 0n)),
      outstanding: dec(outstanding),
      toRefund: dec(toRefund),
      refunded: dec(refunds._sum.amountMinor ?? 0n),
    },
    shops,
    sales,
  };
}
