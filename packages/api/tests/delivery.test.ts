import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const address = { name: "Ama", phone: "(555) 234-5678", line1: "1 Ring Rd", city: "Austin", region: "TX", postalCode: "78701" };
const names = ["admin", "buyer", "rider", "rider2", "other"];
const emails = names.map((n) => `dl-${n}-${stamp}@lazaada.test`);

type Verb = "get" | "post" | "put" | "patch" | "delete";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let buyer: ReturnType<typeof as>;
let rider: ReturnType<typeof as>;
let rider2: ReturnType<typeof as>;
let other: ReturnType<typeof as>;

let sellerId = "";
let productId = "";
let courierId = "";

async function placeOrder(): Promise<{ orderId: string; shipmentId: string }> {
  await buyer("post", "/cart/items").send({ productId, qty: 1 }).expect(201);
  const orderId = (await buyer("post", "/orders").send({ address, paymentMethod: "cod" }).expect(201)).body.id as string;
  const shipmentId = (await prisma.shipment.findFirstOrThrow({ where: { orderId } })).id;
  return { orderId, shipmentId };
}
const tracking = async (orderId: string) => (await buyer("get", `/orders/${orderId}/tracking`).expect(200)).body.parcels[0];
const job = async (who: ReturnType<typeof as>, deliveryId: string) =>
  (await who("get", "/courier/jobs").expect(200)).body.items.find((j: { id: string }) => j.id === deliveryId);
const assign = (shipmentId: string, id = courierId) => admin("put", `/admin/shipments/${shipmentId}/delivery`).send({ service: "RIDER", courierId: id });
const step = (who: ReturnType<typeof as>, deliveryId: string, status: string, code?: string) =>
  who("post", `/courier/jobs/${deliveryId}/status`).send({ status, ...(code ? { code } : {}) });

beforeAll(async () => {
  const tokens = await Promise.all(emails.map(signUp));
  [admin, buyer, rider, rider2, other] = tokens.map((t) => as(t)) as [ReturnType<typeof as>, ReturnType<typeof as>, ReturnType<typeof as>, ReturnType<typeof as>, ReturnType<typeof as>];
  for (const who of [admin, buyer, rider, rider2, other]) await who("get", "/me").expect(200);
  await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  const category = await prisma.category.findFirstOrThrow();
  sellerId = (await prisma.seller.create({ data: { name: `Delivery Shop ${stamp}`, slug: `delivery-shop-${stamp}`, city: "Austin" } })).id;
  productId = (
    await prisma.product.create({
      data: {
        title: `Delivery Lamp ${stamp}`, slug: `delivery-lamp-${stamp}`, description: "A lamp", priceMinor: 1500n,
        categoryId: category.id, sellerId, variants: { create: { name: "Default", sku: `DL-${stamp}`, stock: 50 } },
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.order.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.cartItem.deleteMany({ where: { variant: { product: { sellerId } } } });
  await prisma.product.deleteMany({ where: { sellerId } });
  await prisma.seller.deleteMany({ where: { id: sellerId } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("delivery people", () => {
  it("only order staff can add one, and only for an account that exists", async () => {
    await rider("post", "/admin/couriers").send({ identifier: emails[2], vehicle: "Motorbike" }).expect(403);
    await admin("post", "/admin/couriers").send({ identifier: `nobody-${stamp}@lazaada.test`, vehicle: "Motorbike" }).expect(404);
    expect((await rider("get", "/me/courier").expect(200)).body.courier).toBeNull();
    await rider("get", "/courier/jobs").expect(403);
    courierId = (await admin("post", "/admin/couriers").send({ identifier: emails[2], vehicle: "Motorbike", plate: "TX-42" }).expect(201)).body.id;
    await admin("post", "/admin/couriers").send({ identifier: emails[2], vehicle: "Car" }).expect(409);
    expect((await rider("get", "/me/courier").expect(200)).body.courier.vehicle).toBe("Motorbike");
  });
});

describe("a parcel from assignment to the door", () => {
  let orderId = "";
  let shipmentId = "";
  let id = "";
  let code = "";

  it("is assigned, and the buyer sees who is coming and gets a handover code", async () => {
    ({ orderId, shipmentId } = await placeOrder());
    expect((await tracking(orderId)).delivery).toBeNull();
    await assign(shipmentId).expect(204);
    const d = (await tracking(orderId)).delivery;
    ({ id, code } = d);
    expect(d.status).toBe("ASSIGNED");
    expect(d.person).toMatchObject({ vehicle: "Motorbike", plate: "TX-42" });
    // an account without a name must not fall back to its email address, which the buyer would then see
    expect(d.person.name).not.toContain("@");
    expect(code).toMatch(/^\d{4}$/);
    const mine = await job(rider, id);
    expect(mine.address.line1).toBe("1 Ring Rd");
    expect(mine.collect).toMatch(/^\$\d/);
    expect(JSON.stringify(mine)).not.toContain(`"code"`);
  });

  it("is private: other accounts see neither the order nor the job", async () => {
    await other("get", `/orders/${orderId}/tracking`).expect(404);
    await other("put", `/orders/${orderId}/drop-off`).send({ lat: 30, lng: -97 }).expect(404);
    await step(other, id, "PICKED_UP").expect(403);
  });

  it("does not share a position before pickup", async () => {
    expect((await rider("post", "/courier/location").send({ lat: 30.27, lng: -97.74 }).expect(200)).body.tracked).toBe(0);
    expect((await tracking(orderId)).delivery.location).toBeNull();
    await step(rider, id, "DELIVERED", code).expect(409);
  });

  it("sends the shipment on pickup and shows the rider with an estimate once the buyer pins their door", async () => {
    await buyer("put", `/orders/${orderId}/drop-off`).send({ lat: 30.2, lng: -97.67 }).expect(200);
    await step(rider, id, "PICKED_UP").expect(200);
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id: shipmentId } })).status).toBe("SHIPPED");
    expect((await rider("post", "/courier/location").send({ lat: 30.27, lng: -97.74 }).expect(200)).body.tracked).toBe(1);
    const d = (await tracking(orderId)).delivery;
    expect(d.location).toMatchObject({ lat: 30.27, lng: -97.74 });
    expect(d.distanceKm).toBeGreaterThan(5);
    expect(d.etaMinutes).toBeGreaterThan(5);
    await rider("post", "/courier/location").send({ lat: 200, lng: 0 }).expect(400);
    await assign(shipmentId).expect(409);
  });

  it("is handed over only with the buyer's code, and money is not marked received", async () => {
    await step(rider, id, "DELIVERED").expect(400);
    const wrong = code === "0000" ? "1111" : "0000";
    expect((await step(rider, id, "DELIVERED", wrong).expect(400)).body.error.code).toBe("WRONG_CODE");
    await step(rider, id, "ARRIVED").expect(200);
    await step(rider, id, "DELIVERED", code).expect(200);
    const after = await tracking(orderId);
    expect(after.status).toBe("DELIVERED");
    expect(after.delivery).toMatchObject({ status: "DELIVERED", code: null, location: null });
    expect(after.delivery.events.map((e: { status: string }) => e.status)).toEqual(["ASSIGNED", "PICKED_UP", "ARRIVED", "DELIVERED"]);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
    expect(payment).toMatchObject({ status: "PENDING", verified: false });
    expect((await job(rider, id)).address).toBeNull();
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id } })).lat).toBeNull();
    await step(rider, id, "FAILED").expect(409);
  });

  it("locks after five wrong codes, even for the right one afterwards", async () => {
    const next = await placeOrder();
    await assign(next.shipmentId).expect(204);
    const d = (await tracking(next.orderId)).delivery;
    await step(rider, d.id, "PICKED_UP").expect(200);
    const wrong = d.code === "0000" ? "1111" : "0000";
    for (let i = 0; i < 5; i++) await step(rider, d.id, "DELIVERED", wrong).expect(400);
    await step(rider, d.id, "DELIVERED", d.code).expect(429);

    // a failed attempt can be given to someone else, with a new code and a fresh count
    await step(rider, d.id, "FAILED").expect(200);
    const second = (await admin("post", "/admin/couriers").send({ identifier: emails[3], vehicle: "Van" }).expect(201)).body.id;
    await assign(next.shipmentId, second).expect(204);
    await step(rider, d.id, "PICKED_UP").expect(404);
    const fresh = (await tracking(next.orderId)).delivery;
    expect(fresh.person.vehicle).toBe("Van");
    await step(rider2, d.id, "PICKED_UP").expect(200);
    await step(rider2, d.id, "DELIVERED", fresh.code).expect(200);
  });

  it("a cancelled order cannot be picked up", async () => {
    const next = await placeOrder();
    await assign(next.shipmentId).expect(204);
    const d = (await tracking(next.orderId)).delivery;
    await buyer("post", `/orders/${next.orderId}/cancel`).expect(200);
    expect((await step(rider, d.id, "PICKED_UP").expect(409)).body.error.code).toBe("ORDER_CANCELLED");
    expect((await tracking(next.orderId)).delivery).toMatchObject({ status: "CANCELLED", code: null });
  });

  it("switching a delivery person off stops them at once", async () => {
    await admin("patch", `/admin/couriers/${courierId}`).send({ active: false }).expect(200);
    await rider("get", "/courier/jobs").expect(403);
    const next = await placeOrder();
    await assign(next.shipmentId).expect(409);
    await admin("patch", `/admin/couriers/${courierId}`).send({ active: true }).expect(200);
  });
});

describe("a Bolt rider booked by staff", () => {
  it("is shown with their details and trip link, and staff move the delivery along", async () => {
    const { orderId, shipmentId } = await placeOrder();
    const bolt = { service: "BOLT", riderName: "Sam", riderPhone: "(512) 555-0142", vehicle: "Toyota", plate: "BLT-1", trackingUrl: "https://bolt.eu/t/abc" };
    await admin("put", `/admin/shipments/${shipmentId}/delivery`).send({ ...bolt, trackingUrl: "javascript:alert(1)" }).expect(400);
    await admin("put", `/admin/shipments/${shipmentId}/delivery`).send(bolt).expect(204);
    let d = (await tracking(orderId)).delivery;
    expect(d).toMatchObject({ service: "BOLT", trackingUrl: "https://bolt.eu/t/abc", person: { name: "Sam", plate: "BLT-1" } });

    const waiting = (await admin("get", "/admin/deliveries?view=active").expect(200)).body.items;
    expect(waiting.some((r: { shipmentId: string }) => r.shipmentId === shipmentId)).toBe(true);

    await other("post", `/admin/deliveries/${d.id}/status`).send({ status: "PICKED_UP" }).expect(403);
    await admin("post", `/admin/deliveries/${d.id}/status`).send({ status: "PICKED_UP" }).expect(204);
    await admin("post", `/admin/deliveries/${d.id}/status`).send({ status: "DELIVERED" }).expect(204);
    d = (await tracking(orderId)).delivery;
    expect(d.status).toBe("DELIVERED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("DELIVERED");
  });
});
