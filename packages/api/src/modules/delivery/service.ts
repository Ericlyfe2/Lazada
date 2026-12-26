import { randomInt } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  DELIVERY_NEXT,
  IN_TRANSIT,
  MAX_CODE_TRIES,
  distanceKm,
  etaMinutes,
  isPlaceholderEmail,
  formatPhone,
  toMoney,
  baseContext,
  type DeliveryAssign,
  type DeliveryPerson,
  type DeliveryStatus,
  type DeliveryView,
  type Point,
} from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { advanceShipment, lockOrder, TX_BUDGET } from "../orders/fulfilment.js";

type Tx = Prisma.TransactionClient;

const newCode = (): string => String(randomInt(0, 10_000)).padStart(4, "0");
export const out = (s: DeliveryStatus): boolean => IN_TRANSIT.includes(s);
const gone = (shipment: string): boolean => shipment === "CANCELLED" || shipment === "RETURNED";

export const deliveryInclude = {
  courier: { include: { user: { select: { firstName: true, lastName: true, phone: true, email: true } } } },
  events: { orderBy: [{ at: "asc" as const }, { id: "asc" as const }] },
} satisfies Prisma.DeliveryInclude;
export type DeliveryRow = Prisma.DeliveryGetPayload<{ include: typeof deliveryInclude }>;

type Account = { firstName: string | null; lastName: string | null; email: string; phone: string | null };
/** The name on the account, or "" when it has none. */
export const fullName = (u: Account): string => [u.firstName, u.lastName].filter(Boolean).join(" ");
/** How staff reach an account. Never shown to buyers: it can be a private email address. */
export const contactOf = (u: Pick<Account, "email" | "phone">): string => (isPlaceholderEmail(u.email) ? (u.phone ? formatPhone(u.phone) : "") : u.email);

/** `staff` may see the account's contact in place of a missing name; a buyer must not. */
export function personOf(d: DeliveryRow, staff = false): DeliveryPerson {
  if (d.service === "RIDER" && d.courier) {
    const u = d.courier.user;
    return { name: fullName(u) || (staff ? contactOf(u) : "") || "Delivery person", phone: u.phone ? formatPhone(u.phone) : null, vehicle: d.courier.vehicle, plate: d.courier.plate };
  }
  return { name: d.riderName ?? "Delivery person", phone: d.riderPhone, vehicle: d.vehicle, plate: d.plate };
}

export const pointOf = (lat: number | null, lng: number | null): Point | null => (lat === null || lng === null ? null : { lat, lng });
export const money = (minor: bigint): string => toMoney(minor, baseContext(new Date())).formatted;

/**
 * What the buyer is told. Their code is shown only while there is still something to hand over, and the delivery
 * person's position only while the parcel is actually out: never before pickup or after the delivery ends.
 */
export function buyerView(d: DeliveryRow, shipmentStatus: string): DeliveryView {
  const status: DeliveryStatus = gone(shipmentStatus) ? "CANCELLED" : shipmentStatus === "DELIVERED" ? "DELIVERED" : d.status;
  const live = out(status);
  const here = live ? pointOf(d.lat, d.lng) : null;
  const door = pointOf(d.destLat, d.destLng);
  const km = here && door ? distanceKm(here, door) : null;
  return {
    id: d.id,
    service: d.service,
    status,
    person: personOf(d),
    trackingUrl: d.trackingUrl,
    code: live || status === "ASSIGNED" ? d.code : null,
    location: here && d.locatedAt ? { ...here, at: d.locatedAt.toISOString() } : null,
    destination: door,
    distanceKm: km === null ? null : Math.round(km * 10) / 10,
    etaMinutes: km === null || status === "ARRIVED" ? null : etaMinutes(km),
    events: d.events.map((e) => ({ status: e.status, note: e.note, at: e.at.toISOString() })),
  };
}

/** Gives a shipment to a delivery person, or gives it to another one after a failed or cancelled attempt. */
export async function assignDelivery(shipmentId: string, input: DeliveryAssign): Promise<void> {
  const shipment = await prisma.shipment.findUnique({ where: { id: shipmentId }, include: { order: { select: { userId: true } } } });
  if (!shipment) throw new AppError(404, "SHIPMENT_NOT_FOUND", "Shipment not found");

  if (input.service === "RIDER") {
    const courier = await prisma.courier.findUnique({ where: { id: input.courierId }, include: { user: { select: { status: true, deletedAt: true } } } });
    if (!courier) throw new AppError(404, "COURIER_NOT_FOUND", "Delivery person not found");
    if (!courier.active || courier.user.deletedAt || courier.user.status !== "ACTIVE") {
      throw new AppError(409, "COURIER_INACTIVE", "That delivery person is not active");
    }
    // they would be holding both sides of the handover code
    if (courier.userId === shipment.order.userId) throw new AppError(409, "COURIER_IS_BUYER", "A delivery person cannot carry their own order");
  }

  const rider =
    input.service === "RIDER"
      ? { courierId: input.courierId, riderName: null, riderPhone: null, vehicle: null, plate: null, trackingUrl: null }
      : { courierId: null, riderName: input.riderName, riderPhone: input.riderPhone, vehicle: input.vehicle ?? null, plate: input.plate || null, trackingUrl: input.trackingUrl ?? null };

  await prisma.$transaction(async (tx) => {
    await lockOrder(tx, shipment.orderId);
    const now = await tx.shipment.findUniqueOrThrow({ where: { id: shipmentId }, include: { delivery: true } });
    if (now.status !== "PROCESSING" && now.status !== "SHIPPED") {
      throw new AppError(409, "STATUS_NOT_ALLOWED", `A ${now.status.toLowerCase()} shipment cannot be given to a delivery person`);
    }
    if (now.delivery && out(now.delivery.status)) {
      throw new AppError(409, "DELIVERY_UNDER_WAY", "This parcel is already on its way. Mark that attempt failed before giving it to someone else.");
    }
    const fresh = { service: input.service, status: "ASSIGNED" as const, code: newCode(), codeTries: 0, lat: null, lng: null, locatedAt: null, ...rider };
    const row = await tx.delivery.upsert({ where: { shipmentId }, create: { shipmentId, ...fresh }, update: fresh });
    await tx.deliveryEvent.create({ data: { deliveryId: row.id, status: "ASSIGNED" } });
  }, TX_BUDGET);
}

/**
 * Moves a delivery one step and its shipment with it: picking up sends the shipment (so an unpaid online order
 * cannot leave), handing over marks it delivered. Money is never marked as received here.
 */
export async function advanceDelivery(
  deliveryId: string,
  to: DeliveryStatus,
  by: { courierId?: string; code?: string | undefined; note?: string | undefined },
): Promise<void> {
  const where = { id: deliveryId, ...(by.courierId ? { courierId: by.courierId } : {}) };
  const found = await prisma.delivery.findFirst({ where, include: { shipment: { select: { orderId: true } } } });
  if (!found) throw new AppError(404, "DELIVERY_NOT_FOUND", "Delivery not found");

  // The delivery person proves the handover with the buyer's code. Every try is counted before it is compared, and the
  // count is saved even when the step is refused, so the four digits cannot be guessed. Staff need no code.
  if (to === "DELIVERED" && by.courierId) {
    if (!DELIVERY_NEXT[found.status].includes(to)) throw notAllowed(found.status, to);
    if (!by.code) throw new AppError(400, "CODE_REQUIRED", "Ask the customer for their 4-digit delivery code");
    const counted = await prisma.delivery.updateMany({ where: { id: deliveryId, codeTries: { lt: MAX_CODE_TRIES } }, data: { codeTries: { increment: 1 } } });
    if (counted.count === 0) throw new AppError(429, "CODE_LOCKED", "Too many wrong codes. Ask the shop to finish this delivery.");
    if (by.code !== found.code) throw new AppError(400, "WRONG_CODE", "That code does not match. Check it with the customer.");
  }

  await prisma.$transaction(async (tx) => {
    await lockOrder(tx, found.shipment.orderId);
    const d = await tx.delivery.findUniqueOrThrow({ where: { id: deliveryId }, include: { shipment: { select: { id: true, status: true } } } });
    if (!DELIVERY_NEXT[d.status].includes(to) || (by.courierId && d.courierId !== by.courierId)) throw notAllowed(d.status, to);
    if (gone(d.shipment.status) && to !== "CANCELLED") throw new AppError(409, "ORDER_CANCELLED", "This parcel was cancelled. Do not deliver it.");
    await followShipment(tx, d.shipment, to);
    const ended = !out(to);
    await tx.delivery.update({ where: { id: d.id }, data: { status: to, ...(ended ? { lat: null, lng: null, locatedAt: null } : {}) } });
    await tx.deliveryEvent.create({ data: { deliveryId: d.id, status: to, note: by.note || null } });
  }, TX_BUDGET);
}

async function followShipment(tx: Tx, shipment: { id: string; status: string }, to: DeliveryStatus): Promise<void> {
  if (to === "PICKED_UP" && shipment.status === "PROCESSING") await advanceShipment(tx, shipment.id, "SHIPPED");
  if (to === "DELIVERED" && shipment.status === "SHIPPED") await advanceShipment(tx, shipment.id, "DELIVERED");
}

const notAllowed = (from: DeliveryStatus, to: DeliveryStatus): AppError =>
  new AppError(409, "STATUS_NOT_ALLOWED", `A delivery that is ${from.toLowerCase().replace(/_/g, " ")} cannot become ${to.toLowerCase().replace(/_/g, " ")}`);
