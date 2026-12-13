import { z } from "zod";
import type { AddressFields } from "./dto.js";

/** Who carries the parcel: one of the shop's own delivery people, or a rider booked in the Bolt app by staff. */
export const DELIVERY_SERVICES = ["RIDER", "BOLT"] as const;
export type DeliveryService = (typeof DELIVERY_SERVICES)[number];

export const DELIVERY_STATUSES = ["ASSIGNED", "PICKED_UP", "ON_THE_WAY", "ARRIVED", "DELIVERED", "FAILED", "CANCELLED"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  ASSIGNED: "Delivery person assigned",
  PICKED_UP: "Parcel picked up",
  ON_THE_WAY: "On the way to you",
  ARRIVED: "Arrived at your address",
  DELIVERED: "Delivered",
  FAILED: "Delivery attempt failed",
  CANCELLED: "Delivery cancelled",
};

/** The only moves a delivery may make. FAILED and CANCELLED start again only when staff assign it anew. */
export const DELIVERY_NEXT: Record<DeliveryStatus, DeliveryStatus[]> = {
  ASSIGNED: ["PICKED_UP", "CANCELLED"],
  PICKED_UP: ["ON_THE_WAY", "ARRIVED", "DELIVERED", "FAILED"],
  ON_THE_WAY: ["ARRIVED", "DELIVERED", "FAILED"],
  ARRIVED: ["DELIVERED", "FAILED"],
  DELIVERED: [],
  FAILED: [],
  CANCELLED: [],
};

/** While in one of these, the parcel is out: its delivery person's position may be shared with the buyer. */
export const IN_TRANSIT: readonly DeliveryStatus[] = ["PICKED_UP", "ON_THE_WAY", "ARRIVED"];

/** Wrong handover codes allowed before the delivery is locked and staff have to step in. */
export const MAX_CODE_TRIES = 5;

export interface Point { lat: number; lng: number }

/** Straight-line distance over the earth's surface. */
export function distanceKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * A rough arrival time: roads are about 30% longer than the straight line, ridden at 25 km/h.
 * It is shown to the buyer as an estimate and never as a promise.
 */
export const etaMinutes = (km: number): number => Math.max(1, Math.ceil(((km * 1.3) / 25) * 60));

export const pointSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict();

const short = z.string().trim().min(1).max(60);
const plate = z.string().trim().max(20);

export const courierCreateSchema = z.object({ identifier: z.string().trim().min(3).max(254), vehicle: short, plate: plate.optional() }).strict();
export const courierPatchSchema = z.object({ vehicle: short.optional(), plate: plate.nullable().optional(), active: z.boolean().optional() }).strict();

const httpsLink = z.string().trim().max(500).url().refine((v) => v.startsWith("https://"), "The link must start with https://");

export const deliveryAssignSchema = z.discriminatedUnion("service", [
  z.object({ service: z.literal("RIDER"), courierId: z.string().uuid() }).strict(),
  z.object({
    service: z.literal("BOLT"),
    riderName: short,
    riderPhone: z.string().trim().min(5).max(30),
    vehicle: short.optional(),
    plate: plate.optional(),
    trackingUrl: httpsLink.optional(),
  }).strict(),
]);
export type DeliveryAssign = z.infer<typeof deliveryAssignSchema>;

const step = z.enum(["PICKED_UP", "ON_THE_WAY", "ARRIVED", "DELIVERED", "FAILED"]);
const note = z.string().trim().max(200).optional();
export const courierStatusSchema = z.object({ status: step, code: z.string().regex(/^\d{4}$/).optional(), note }).strict();
export const staffStatusSchema = z.object({ status: z.enum(["PICKED_UP", "ON_THE_WAY", "ARRIVED", "DELIVERED", "FAILED", "CANCELLED"]), note }).strict();

export interface DeliveryPerson { name: string; phone: string | null; vehicle: string | null; plate: string | null }
export interface DeliveryEventView { status: DeliveryStatus; note: string | null; at: string }

/** One parcel's delivery, as the buyer sees it. */
export interface DeliveryView {
  id: string;
  service: DeliveryService;
  status: DeliveryStatus;
  person: DeliveryPerson;
  /** A trip link staff pasted from the Bolt app. */
  trackingUrl: string | null;
  /** The handover code the buyer reads out; null once there is nothing left to hand over. */
  code: string | null;
  location: (Point & { at: string }) | null;
  destination: Point | null;
  distanceKm: number | null;
  etaMinutes: number | null;
  events: DeliveryEventView[];
}

export interface TrackedParcel { shipmentId: string; seller: string; status: string; items: string[]; delivery: DeliveryView | null }
export interface OrderTracking { orderId: string; number: string; status: string; placedAt: string; address: AddressFields | null; parcels: TrackedParcel[] }

export interface CourierProfile { id: string; vehicle: string; plate: string | null }

/** One parcel on the delivery person's list. The address is only sent while the job is still open. */
export interface CourierJob {
  id: string;
  status: DeliveryStatus;
  orderNumber: string;
  seller: string;
  pickupCity: string;
  items: { title: string; qty: number }[];
  address: AddressFields | null;
  destination: Point | null;
  /** Cash still to collect for the WHOLE order, or null when it was paid online. */
  collect: string | null;
  parcelsInOrder: number;
  updatedAt: string;
}

export interface AdminCourier { id: string; name: string; contact: string; vehicle: string; plate: string | null; active: boolean; openJobs: number }

export interface AdminDeliveryRow {
  shipmentId: string;
  orderNumber: string;
  customer: string;
  seller: string;
  shipmentStatus: string;
  address: string;
  placedAt: string;
  delivery: { id: string; service: DeliveryService; status: DeliveryStatus; person: DeliveryPerson; trackingUrl: string | null; lastSeenAt: string | null } | null;
}
