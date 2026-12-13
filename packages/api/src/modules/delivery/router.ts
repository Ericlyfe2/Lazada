import { Router } from "express";
import { IN_TRANSIT, courierStatusSchema, pointSchema, type CourierJob, type CourierProfile, type OrderTracking, type TrackedParcel } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse, requireUser } from "../../lib/errors.js";
import { addressFields } from "../../lib/address.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { advanceDelivery, buyerView, deliveryInclude, money, pointOf } from "./service.js";

export const deliveryRouter = Router();

// ---------- the buyer ----------

async function tracking(orderId: string, userId: string): Promise<OrderTracking> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    include: {
      address: true,
      items: true,
      shipments: { orderBy: { id: "asc" }, include: { seller: { select: { name: true } }, delivery: { include: deliveryInclude } } },
    },
  });
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  const parcels: TrackedParcel[] = order.shipments.map((s) => ({
    shipmentId: s.id,
    seller: s.seller.name,
    status: s.status,
    items: order.items.filter((i) => i.sellerId === s.sellerId).map((i) => `${i.qty}× ${i.titleSnapshot}`),
    delivery: s.delivery ? buyerView(s.delivery, s.status) : null,
  }));
  return {
    orderId: order.id,
    number: order.id.slice(0, 8).toUpperCase(),
    status: order.status,
    placedAt: order.placedAt.toISOString(),
    address: order.address ? addressFields(order.address) : null,
    parcels,
  };
}

deliveryRouter.get("/orders/:id/tracking", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await tracking(param(req, "id"), requireUser(req)));
});

/** The buyer pins their door (or takes the pin back), so the delivery person and the estimate have somewhere to aim. */
async function setDropOff(orderId: string, userId: string, point: { lat: number; lng: number } | null): Promise<void> {
  const order = await prisma.order.findFirst({ where: { id: orderId, userId }, select: { id: true } });
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  const changed = await prisma.delivery.updateMany({
    where: { shipment: { orderId }, status: { in: ["ASSIGNED", ...IN_TRANSIT] } },
    data: { destLat: point?.lat ?? null, destLng: point?.lng ?? null },
  });
  if (changed.count === 0) throw new AppError(409, "NO_DELIVERY", "No delivery is waiting for this order");
}

deliveryRouter.put("/orders/:id/drop-off", rateLimit(20, 60_000), async (req, res) => {
  const userId = requireUser(req);
  await setDropOff(param(req, "id"), userId, parse(pointSchema, req.body));
  res.json(await tracking(param(req, "id"), userId));
});

deliveryRouter.delete("/orders/:id/drop-off", async (req, res) => {
  const userId = requireUser(req);
  await setDropOff(param(req, "id"), userId, null);
  res.json(await tracking(param(req, "id"), userId));
});

// ---------- the delivery person ----------

/** The acting account's delivery-person row. Read on every request, so switching someone off takes effect at once. */
async function courierOf(userId: string): Promise<{ id: string }> {
  const courier = await prisma.courier.findUnique({ where: { userId }, select: { id: true, active: true } });
  if (!courier?.active) throw new AppError(403, "NOT_A_COURIER", "This account is not set up as a delivery person");
  return courier;
}

deliveryRouter.get("/me/courier", async (req, res) => {
  const row = await prisma.courier.findUnique({ where: { userId: requireUser(req) } });
  const courier: CourierProfile | null = row?.active ? { id: row.id, vehicle: row.vehicle, plate: row.plate } : null;
  res.json({ courier });
});

async function jobs(courierId: string): Promise<CourierJob[]> {
  const rows = await prisma.delivery.findMany({
    // open parcels, plus what was finished in the last day
    where: { courierId, OR: [{ status: { in: ["ASSIGNED", ...IN_TRANSIT] } }, { updatedAt: { gte: new Date(Date.now() - 86_400_000) } }] },
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: {
      shipment: {
        include: {
          seller: { select: { name: true, city: true } },
          order: { include: { address: true, items: true, payment: true, shipments: { select: { status: true } } } },
        },
      },
    },
  });
  return rows.map((d) => {
    const { shipment } = d;
    const order = shipment.order;
    const cancelled = shipment.status === "CANCELLED" || shipment.status === "RETURNED";
    const status = cancelled ? "CANCELLED" : shipment.status === "DELIVERED" ? "DELIVERED" : d.status;
    // the customer's name, phone and address are only needed while the parcel still has to get there
    const open = status === "ASSIGNED" || (IN_TRANSIT as readonly string[]).includes(status);
    const owed = order.payment && (order.payment.method === "COD" || order.payment.method === "MOMO") && order.payment.status === "PENDING";
    return {
      id: d.id,
      status,
      orderNumber: order.id.slice(0, 8).toUpperCase(),
      seller: shipment.seller.name,
      pickupCity: shipment.seller.city,
      items: order.items.filter((i) => i.sellerId === shipment.sellerId).map((i) => ({ title: i.titleSnapshot, qty: i.qty })),
      address: open && order.address ? addressFields(order.address) : null,
      destination: open ? pointOf(d.destLat, d.destLng) : null,
      collect: open && owed ? money(order.payment!.amountMinor) : null,
      parcelsInOrder: order.shipments.filter((s) => s.status !== "CANCELLED").length,
      updatedAt: d.updatedAt.toISOString(),
    };
  });
}

deliveryRouter.get("/courier/jobs", async (req, res) => {
  const courier = await courierOf(requireUser(req));
  res.setHeader("Cache-Control", "no-store");
  res.json({ items: await jobs(courier.id) });
});

deliveryRouter.post("/courier/jobs/:id/status", rateLimit(60, 60_000), async (req, res) => {
  const courier = await courierOf(requireUser(req));
  const body = parse(courierStatusSchema, req.body);
  await advanceDelivery(param(req, "id"), body.status, { courierId: courier.id, code: body.code, note: body.note });
  await bumpFeedVersion();
  res.json({ items: await jobs(courier.id) });
});

/** Where the delivery person is now. Kept only on parcels that are out; `tracked` says how many that was. */
deliveryRouter.post("/courier/location", rateLimit(60, 60_000), async (req, res) => {
  const courier = await courierOf(requireUser(req));
  const { lat, lng } = parse(pointSchema, req.body);
  const changed = await prisma.delivery.updateMany({ where: { courierId: courier.id, status: { in: [...IN_TRANSIT] } }, data: { lat, lng, locatedAt: new Date() } });
  res.json({ tracked: changed.count });
});
