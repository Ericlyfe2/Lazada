/** What an order comes to once the parcels that were cancelled or returned are taken off it. */
type Order = {
  subtotalMinor: bigint;
  discountMinor: bigint;
  shippingMinor: bigint;
  taxMinor: bigint;
  items: { sellerId: string | null; qty: number; unitPriceMinor: bigint }[];
  shipments: { sellerId: string; status: string }[];
};

const dropped = (s: { status: string }): boolean => s.status === "CANCELLED" || s.status === "RETURNED";

/** The parcels that were not cancelled or returned. */
export const keptShipments = <S extends { status: string }>(shipments: S[]): S[] => shipments.filter((s) => !dropped(s));

/** The items the customer keeps: those of every shop whose parcel was not cancelled or returned. */
export function keptItems<T extends Order>(o: T): T["items"] {
  const gone = new Set(o.shipments.filter(dropped).map((s) => s.sellerId));
  return o.items.filter((i) => !gone.has(i.sellerId ?? ""));
}

const sum = (items: Order["items"]): bigint => items.reduce((a, i) => a + i.unitPriceMinor * BigInt(i.qty), 0n);

/**
 * The part of the voucher that belongs to the items the customer keeps. A voucher is spread over the items by price, so
 * giving one back returns what was paid for it, and buying more only to return it does not keep the whole discount.
 * Rounded up: a half cent goes to the customer.
 */
export function keptDiscount(o: Order): bigint {
  if (o.discountMinor === 0n || o.subtotalMinor === 0n) return 0n;
  return (o.discountMinor * sum(keptItems(o)) + o.subtotalMinor - 1n) / o.subtotalMinor;
}

/** Kept items less their part of the voucher, plus delivery and the service fee. */
export const orderDue = (o: Order): bigint => sum(keptItems(o)) - keptDiscount(o) + o.shippingMinor + o.taxMinor;
