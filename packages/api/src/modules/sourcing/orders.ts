import type { Prisma, SupplierOrder, SupplierOrderStatus } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { logEvent } from "./events.js";
import { buildContext } from "./context.js";
import { getAdapter } from "./registry.js";
import { sellableStock } from "./inventory.js";
import { getSettings } from "./settings.js";

/** Keeps the parcel records in step with the supplier order: one row per tracking number. */
async function recordShipment(so: SupplierOrder, now: Date, previousTracking?: string | null): Promise<void> {
  if (previousTracking && previousTracking !== so.trackingNumber) await prisma.supplierShipment.deleteMany({ where: { supplierOrderId: so.id, trackingNumber: previousTracking } }); // a corrected tracking number replaces the wrong one
  if (so.trackingNumber) {
    const status = so.status === "DELIVERED" ? "DELIVERED" : so.status === "SHIPPED" ? "IN_TRANSIT" : "PENDING";
    const fields = { carrier: so.carrier, trackingUrl: so.trackingUrl, status, estimatedDelivery: so.estimatedDelivery, shippedAt: so.shippedAt, deliveredAt: so.deliveredAt, lastCheckedAt: now } as const;
    await prisma.supplierShipment.upsert({ where: { supplierOrderId_trackingNumber: { supplierOrderId: so.id, trackingNumber: so.trackingNumber } }, create: { supplierOrderId: so.id, trackingNumber: so.trackingNumber, ...fields }, update: fields });
  }
  if (so.status === "DELIVERED") await prisma.supplierShipment.updateMany({ where: { supplierOrderId: so.id, status: { not: "DELIVERED" } }, data: { status: "DELIVERED", deliveredAt: so.deliveredAt ?? now } });
  if (so.status === "CANCELLED" || so.status === "REJECTED") await prisma.supplierShipment.updateMany({ where: { supplierOrderId: so.id, status: { notIn: ["DELIVERED", "EXCEPTION"] } }, data: { status: "EXCEPTION" } });
}

interface Line { orderItemId: string; productVariantId: string; supplierVariantId: string; externalId: string; sku: string | null; qty: number; costMinor: string; currency: string; title: string }

/** Legal moves. A finished order (delivered, cancelled, rejected, failed) never moves again. */
const NEXT: Record<SupplierOrderStatus, SupplierOrderStatus[]> = {
  PENDING: ["SUBMITTED", "CANCELLED", "FAILED"],
  SUBMITTED: ["CONFIRMED", "REJECTED", "SHIPPED", "CANCELLED", "FAILED"],
  CONFIRMED: ["SHIPPED", "CANCELLED", "REJECTED"],
  SHIPPED: ["DELIVERED"],
  DELIVERED: [], CANCELLED: [], REJECTED: [], FAILED: ["PENDING"],
};

/**
 * Splits a PAID customer order into one supplier order per supplier. Idempotent: running it twice returns the same
 * rows (unique orderId + supplierId), so a retry or a double click can never order the goods twice. Items sold by
 * ordinary sellers are ignored. Never runs for an order that has not been paid.
 */
export async function createSupplierOrders(orderId: string, now = new Date()): Promise<SupplierOrder[]> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true, payment: true } });
  if (!order) throw new AppError(404, "NOT_FOUND", "Order not found");
  if (order.payment?.status !== "PAID") throw new AppError(409, "ORDER_NOT_PAID", "Supplier orders are only created for paid orders");
  if (order.status === "CANCELLED" || order.status === "PENDING_PAYMENT" || order.status === "RETURNED") throw new AppError(409, "ORDER_NOT_FULFILLABLE", `An order that is ${order.status.toLowerCase().replace("_", " ")} cannot be fulfilled`);
  const settings = await getSettings();

  const bySupplier = new Map<string, Line[]>();
  for (const it of order.items) {
    if (!it.variantId) continue;
    const offers = await prisma.supplierOffer.findMany({
      where: { productVariantId: it.variantId, active: true },
      include: { supplierVariant: { include: { supplierProduct: { include: { supplier: true } } } } },
    });
    const usable = offers.filter((o) => {
      const s = o.supplierVariant.supplierProduct.supplier;
      return !s.paused && s.verification !== "SUSPENDED" && s.connection !== "DISCONNECTED";
    });
    if (usable.length === 0) continue; // not a sourced item
    // Prefer an offer that can really supply the quantity, then priority, then lowest landed cost.
    const ranked = usable.map((o) => ({ o, ok: sellableStock(o.supplierVariant.stock, o.supplierVariant.stockAt, now, { ...settings, stockBuffer: 0 }) >= it.qty }))
      .sort((a, b) => Number(b.ok) - Number(a.ok) || a.o.priority - b.o.priority || Number((a.o.landedMinor ?? 0n) - (b.o.landedMinor ?? 0n)));
    const pick = ranked[0]!.o;
    const sv = pick.supplierVariant;
    const list = bySupplier.get(sv.supplierProduct.supplierId) ?? [];
    list.push({ orderItemId: it.id, productVariantId: it.variantId, supplierVariantId: sv.id, externalId: sv.externalId, sku: sv.sku, qty: it.qty, costMinor: sv.costMinor.toString(), currency: sv.currency, title: it.titleSnapshot });
    bySupplier.set(sv.supplierProduct.supplierId, list);
  }

  const out: SupplierOrder[] = [];
  for (const [supplierId, lines] of bySupplier) {
    const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    const caps = getAdapter(supplier.integration).capabilities;
    const manual = !(supplier.autoFulfil && caps.placeOrder && supplier.verification === "VERIFIED" && supplier.connection === "CONNECTED");
    const cost = lines.reduce((a, l) => a + BigInt(l.costMinor) * BigInt(l.qty), 0n);
    const row = await prisma.supplierOrder.upsert({
      where: { orderId_supplierId: { orderId, supplierId } },
      create: { orderId, supplierId, manual, items: lines as unknown as Prisma.InputJsonValue, costMinor: cost, currency: lines[0]!.currency },
      update: {},
    });
    out.push(row);
  }
  if (out.length) await logEvent({ level: "INFO", kind: "SUPPLIER_ORDERS", message: `${out.length} supplier order(s) prepared for order ${orderId.slice(0, 8)}`, data: { orderId } });
  return out;
}

/** Places a supplier order through the supplier's verified API. Manual suppliers are refused: a person places those. */
export async function submitSupplierOrder(id: string, now = new Date()): Promise<SupplierOrder> {
  const so = await prisma.supplierOrder.findUnique({ where: { id }, include: { supplier: true } });
  if (!so) throw new AppError(404, "NOT_FOUND", "Supplier order not found");
  if (so.manual) throw new AppError(409, "MANUAL_SUPPLIER", "This supplier is fulfilled by hand. Place the order with them, then record it here.");
  if (so.externalOrderId || so.status !== "PENDING") throw new AppError(409, "ALREADY_SUBMITTED", "This supplier order was already submitted");
  const adapter = getAdapter(so.supplier.integration);
  if (!adapter.placeOrder) throw new AppError(501, "NOT_SUPPORTED", "This integration cannot place orders");
  const order = await prisma.order.findUnique({ where: { id: so.orderId }, include: { address: true, payment: true } });
  if (order?.payment?.status !== "PAID") throw new AppError(409, "ORDER_NOT_PAID", "Supplier orders are only placed for paid orders");
  if (!order.address) throw new AppError(422, "NO_ADDRESS", "The order has no delivery address");
  // claim it first so two clicks cannot both call the supplier
  const claimed = await prisma.supplierOrder.updateMany({ where: { id, status: "PENDING", externalOrderId: null }, data: { status: "SUBMITTED", submittedAt: now } });
  if (claimed.count !== 1) throw new AppError(409, "ALREADY_SUBMITTED", "This supplier order was already submitted");
  const lines = so.items as unknown as Line[];
  try {
    const placed = await adapter.placeOrder(buildContext(so.supplier, now), {
      orderRef: `LZ-${so.orderId.slice(0, 8).toUpperCase()}`, lines: lines.map((l) => ({ variantExternalId: l.externalId, ...(l.sku ? { sku: l.sku } : {}), qty: l.qty })),
      ship: { name: order.address.name, phone: order.address.phone, line1: order.address.line1, line2: order.address.line2, city: order.address.city, region: order.address.region, postalCode: order.address.postalCode, country: "US" },
    });
    const status: SupplierOrderStatus = placed.status === "REJECTED" ? "REJECTED" : placed.status === "CONFIRMED" ? "CONFIRMED" : "SUBMITTED";
    const row = await prisma.supplierOrder.update({ where: { id }, data: { externalOrderId: placed.externalOrderId, status, rejectionReason: status === "REJECTED" ? (placed.detail ?? "Rejected by the supplier") : null, ...(status === "CONFIRMED" ? { confirmedAt: now } : {}) } });
    await logEvent({ level: "INFO", kind: "SUPPLIER_ORDER_PLACED", message: `Order placed with ${so.supplier.name} (${placed.externalOrderId})`, supplierId: so.supplierId });
    return row;
  } catch (e) {
    const reason = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await prisma.supplierOrder.update({ where: { id }, data: { status: "FAILED", rejectionReason: reason } });
    await logEvent({ level: "ERROR", kind: "SUPPLIER_ORDER_FAILED", message: `${so.supplier.name}: ${reason}`, supplierId: so.supplierId });
    throw e;
  }
}

export interface SupplierOrderPatch { status?: SupplierOrderStatus; externalOrderId?: string; trackingNumber?: string; carrier?: string; trackingUrl?: string; estimatedDelivery?: Date | null; rejectionReason?: string }

/** Admin records what happened outside the system (manual fulfilment) or corrects tracking. Transitions are checked. */
export async function updateSupplierOrder(id: string, patch: SupplierOrderPatch, now = new Date()): Promise<SupplierOrder> {
  const so = await prisma.supplierOrder.findUnique({ where: { id } });
  if (!so) throw new AppError(404, "NOT_FOUND", "Supplier order not found");
  if (patch.status && patch.status !== so.status && !NEXT[so.status].includes(patch.status)) throw new AppError(409, "BAD_TRANSITION", `A ${so.status.toLowerCase()} supplier order cannot become ${patch.status.toLowerCase()}`);
  const data: Prisma.SupplierOrderUpdateInput = {};
  if (patch.status && patch.status !== so.status) {
    data.status = patch.status;
    if (patch.status === "SUBMITTED") data.submittedAt = now;
    if (patch.status === "CONFIRMED") data.confirmedAt = now;
    if (patch.status === "SHIPPED") data.shippedAt = now;
    if (patch.status === "DELIVERED") data.deliveredAt = now;
    if (patch.status === "SHIPPED" && !(patch.trackingNumber ?? so.trackingNumber)) throw new AppError(422, "TRACKING_REQUIRED", "Enter the tracking number before marking it shipped");
  }
  if (patch.externalOrderId !== undefined) data.externalOrderId = patch.externalOrderId;
  if (patch.trackingNumber !== undefined) data.trackingNumber = patch.trackingNumber;
  if (patch.carrier !== undefined) data.carrier = patch.carrier;
  if (patch.trackingUrl !== undefined) data.trackingUrl = patch.trackingUrl;
  if (patch.estimatedDelivery !== undefined) data.estimatedDelivery = patch.estimatedDelivery;
  if (patch.rejectionReason !== undefined) data.rejectionReason = patch.rejectionReason;
  const row = await prisma.supplierOrder.update({ where: { id }, data });
  await recordShipment(row, now, so.trackingNumber);
  return row;
}

/** Pulls status and tracking from the supplier's API for an order that was placed through it. */
export async function syncSupplierOrder(id: string, now = new Date()): Promise<SupplierOrder> {
  const so = await prisma.supplierOrder.findUnique({ where: { id }, include: { supplier: true } });
  if (!so) throw new AppError(404, "NOT_FOUND", "Supplier order not found");
  if (so.manual || !so.externalOrderId) throw new AppError(409, "NOT_API_ORDER", "Only orders placed through a supplier API can be synced");
  const adapter = getAdapter(so.supplier.integration);
  if (!adapter.getOrder) throw new AppError(501, "NOT_SUPPORTED", "This integration cannot report order status");
  const t = await adapter.getOrder(buildContext(so.supplier, now), so.externalOrderId);
  const order: SupplierOrderStatus[] = ["PENDING", "SUBMITTED", "CONFIRMED", "SHIPPED", "DELIVERED"];
  const forward = order.indexOf(t.status as SupplierOrderStatus) > order.indexOf(so.status) || t.status === "CANCELLED" || t.status === "REJECTED";
  const data: Prisma.SupplierOrderUpdateInput = { ...(t.trackingNumber ? { trackingNumber: t.trackingNumber } : {}), ...(t.carrier ? { carrier: t.carrier } : {}), ...(t.trackingUrl ? { trackingUrl: t.trackingUrl } : {}) };
  // a poll that missed the "shipped" step can find a parcel already delivered; that is accepted, with the ship time set too
  const skipsShipped = t.status === "DELIVERED" && (so.status === "SUBMITTED" || so.status === "CONFIRMED");
  if (forward && (NEXT[so.status].includes(t.status as SupplierOrderStatus) || skipsShipped)) {
    data.status = t.status as SupplierOrderStatus;
    if (skipsShipped && !so.shippedAt) data.shippedAt = now;
    if (t.status === "SHIPPED") data.shippedAt = now;
    if (t.status === "DELIVERED") data.deliveredAt = now;
    if (t.status === "CONFIRMED") data.confirmedAt = now;
  }
  const row = await prisma.supplierOrder.update({ where: { id }, data: { ...data, lastSyncedAt: now } });
  await recordShipment(row, now, so.trackingNumber);
  return row;
}
