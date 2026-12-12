import { prisma } from "../../db/prisma.js";

/**
 * What a customer may be told about delivery for a sourced product. Only values a supplier actually stated are used,
 * and only when every supplier that could fill the order has stated them; otherwise the answer is "not confirmed".
 * Nothing here is invented or averaged, and no supplier name, cost or id is ever returned.
 */
export interface OfferDelivery { daysMin: number | null; daysMax: number | null; country: string | null }

export interface DeliverySummary { shipsFrom: string | null; days: string | null }

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** "US" -> "United States"; free text is passed through as the admin typed it. */
export function countryLabel(raw: string | null): string | null {
  const c = raw?.trim();
  if (!c) return null;
  if (/^[A-Za-z]{2}$/.test(c)) {
    try { return regionNames.of(c.toUpperCase()) ?? c.toUpperCase(); } catch { return c.toUpperCase(); }
  }
  return c;
}

export function summariseDelivery(offers: OfferDelivery[]): DeliverySummary {
  if (offers.length === 0) return { shipsFrom: null, days: null };
  const countries = [...new Set(offers.map((o) => countryLabel(o.country)).filter((x): x is string => !!x))];
  const shipsFrom = countries.length === 1 && offers.every((o) => !!o.country) ? countries[0]! : null;
  const stated = offers.every((o) => o.daysMin !== null && o.daysMax !== null && o.daysMin >= 0 && o.daysMax >= o.daysMin);
  if (!stated) return { shipsFrom, days: null };
  const lo = Math.min(...offers.map((o) => o.daysMin!));
  const hi = Math.max(...offers.map((o) => o.daysMax!));
  return { shipsFrom, days: lo === hi ? `${lo} days` : `${lo} to ${hi} days` };
}

/** Delivery rows for the product page of a sourced product. Offers from paused or suspended suppliers do not count. */
export async function sourcedDeliverySpecs(productId: string): Promise<{ label: string; value: string }[]> {
  const variantIds = (await prisma.productVariant.findMany({ where: { productId }, select: { id: true } })).map((v) => v.id);
  const offers = await prisma.supplierOffer.findMany({
    where: { active: true, productVariantId: { in: variantIds }, supplierVariant: { supplierProduct: { supplier: { paused: false, verification: { not: "SUSPENDED" } } } } },
    select: { shipDaysMin: true, shipDaysMax: true, supplierVariant: { select: { supplierProduct: { select: { shipDaysMin: true, shipDaysMax: true, supplier: { select: { country: true } } } } } } },
  });
  const s = summariseDelivery(offers.map((o) => {
    const sp = o.supplierVariant.supplierProduct;
    const quoted = o.shipDaysMin !== null && o.shipDaysMax !== null;
    return { daysMin: quoted ? o.shipDaysMin : sp.shipDaysMin, daysMax: quoted ? o.shipDaysMax : sp.shipDaysMax, country: sp.supplier.country };
  }));
  return [
    { label: "Ships from", value: s.shipsFrom ?? "Not confirmed" },
    { label: "Estimated delivery", value: s.days ? `${s.days} after dispatch (estimate)` : "Not confirmed yet" },
  ];
}
