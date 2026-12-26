import { Router } from "express";
import type { Prisma } from "@prisma/client";
import {
  IN_TRANSIT,
  adminListQuerySchema,
  courierCreateSchema,
  courierPatchSchema,
  deliveryAssignSchema,
  looksLikeEmail,
  normalizePhone,
  staffStatusSchema,
  type AdminCourier,
  type AdminDeliveryRow,
} from "@lazaada/shared";
import { z } from "zod";
import { prisma } from "../../db/prisma.js";
import { AppError, param, parse } from "../../lib/errors.js";
import { requirePermission } from "../../middleware/admin.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { customerSelect } from "../admin/customer.js";
import { advanceDelivery, assignDelivery, contactOf, deliveryInclude, fullName, personOf } from "./service.js";

export const deliveryAdminRouter = Router();

const courierInclude = {
  user: { select: { firstName: true, lastName: true, email: true, phone: true } },
  _count: { select: { deliveries: { where: { status: { in: ["ASSIGNED", ...IN_TRANSIT] } } } } },
} satisfies Prisma.CourierInclude;
const toCourier = (c: Prisma.CourierGetPayload<{ include: typeof courierInclude }>): AdminCourier => ({
  id: c.id,
  name: fullName(c.user) || contactOf(c.user),
  contact: contactOf(c.user),
  vehicle: c.vehicle,
  plate: c.plate,
  active: c.active,
  openJobs: c._count.deliveries,
});

deliveryAdminRouter.get("/couriers", requirePermission("orders:view"), async (_req, res) => {
  const rows = await prisma.courier.findMany({ orderBy: [{ active: "desc" }, { createdAt: "asc" }], take: 200, include: courierInclude });
  res.json({ items: rows.map(toCourier) });
});

/** Turns an existing account, found by its email or mobile number, into a delivery person. */
deliveryAdminRouter.post("/couriers", requirePermission("orders:manage"), async (req, res) => {
  const { identifier, vehicle, plate } = parse(courierCreateSchema, req.body);
  const phone = looksLikeEmail(identifier) ? null : normalizePhone(identifier);
  if (phone && !phone.ok) throw new AppError(400, "VALIDATION_ERROR", "Enter the account's email or 10-digit mobile number");
  const user = await prisma.user.findFirst({
    where: { deletedAt: null, status: "ACTIVE", ...(phone?.ok ? { phoneKey: phone.key } : { email: identifier.toLowerCase() }) },
    select: { id: true, courier: { select: { id: true } } },
  });
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "No active account has that email or number. Ask them to register first.");
  if (user.courier) throw new AppError(409, "COURIER_EXISTS", "That account is already a delivery person");
  const row = await prisma.courier.create({ data: { userId: user.id, vehicle, plate: plate || null }, include: courierInclude });
  res.status(201).json(toCourier(row));
});

deliveryAdminRouter.patch("/couriers/:id", requirePermission("orders:manage"), async (req, res) => {
  const body = parse(courierPatchSchema, req.body);
  const id = param(req, "id");
  if (!(await prisma.courier.findUnique({ where: { id }, select: { id: true } }))) throw new AppError(404, "COURIER_NOT_FOUND", "Delivery person not found");
  const row = await prisma.courier.update({
    where: { id },
    data: {
      ...(body.vehicle !== undefined ? { vehicle: body.vehicle } : {}),
      ...(body.plate !== undefined ? { plate: body.plate || null } : {}),
      ...(body.active !== undefined ? { active: body.active } : {}),
    },
    include: courierInclude,
  });
  res.json(toCourier(row));
});

const listSchema = adminListQuerySchema.extend({ view: z.enum(["waiting", "active", "done"]).default("waiting") });

/** Parcels to hand out, parcels on the way, and finished attempts. */
deliveryAdminRouter.get("/deliveries", requirePermission("orders:view"), async (req, res) => {
  const { view, page, take = 50 } = parse(listSchema, req.query);
  const where: Prisma.ShipmentWhereInput =
    view === "waiting"
      ? { status: { in: ["PROCESSING", "SHIPPED"] }, OR: [{ delivery: null }, { delivery: { status: { in: ["FAILED", "CANCELLED"] } } }] }
      : view === "active"
        ? { status: { in: ["PROCESSING", "SHIPPED"] }, delivery: { status: { in: ["ASSIGNED", ...IN_TRANSIT] } } }
        : { delivery: { isNot: null }, status: { in: ["DELIVERED", "RETURNED", "CANCELLED"] } };
  const [total, rows] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      orderBy: [{ order: { placedAt: "desc" } }, { id: "asc" }],
      skip: (page - 1) * take,
      take,
      include: {
        seller: { select: { name: true } },
        order: { select: { id: true, placedAt: true, address: true, user: { select: customerSelect } } },
        delivery: { include: deliveryInclude },
      },
    }),
  ]);
  const items: AdminDeliveryRow[] = rows.map((s) => {
    const a = s.order.address;
    const d = s.delivery;
    return {
      shipmentId: s.id,
      orderNumber: s.order.id.slice(0, 8).toUpperCase(),
      customer: a?.name ?? contactOf(s.order.user),
      seller: s.seller.name,
      shipmentStatus: s.status,
      address: a ? [a.line1, a.line2, a.city, [a.region, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "",
      placedAt: s.order.placedAt.toISOString(),
      delivery: d ? { id: d.id, service: d.service, status: d.status, person: personOf(d, true), trackingUrl: d.trackingUrl, lastSeenAt: d.locatedAt?.toISOString() ?? null } : null,
    };
  });
  res.json({ items, total, page, take });
});

deliveryAdminRouter.put("/shipments/:id/delivery", requirePermission("orders:manage"), async (req, res) => {
  await assignDelivery(param(req, "id"), parse(deliveryAssignSchema, req.body));
  res.status(204).end();
});

/** Staff keep a Bolt delivery up to date, or step in for a delivery person. */
deliveryAdminRouter.post("/deliveries/:id/status", requirePermission("orders:manage"), async (req, res) => {
  const { status, note } = parse(staffStatusSchema, req.body);
  await advanceDelivery(param(req, "id"), status, { note });
  await bumpFeedVersion();
  res.status(204).end();
});
