import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const email = (who: string) => `rbac-${who}-${stamp}@lazaada.test`;
const people = ["super", "shops", "finance", "support", "customer"] as const;
const tokens = {} as Record<(typeof people)[number], string>;
const ids = {} as Record<(typeof people)[number], string>;
const auth = (who: (typeof people)[number]) => ({ Authorization: `Bearer ${tokens[who]}` });

beforeAll(async () => {
  await Promise.all(
    people.map(async (who) => {
      tokens[who] = await signUp(email(who));
    }),
  );
  for (const who of people) {
    const me = await request(app).get("/api/v1/me").set(auth(who)).expect(200);
    ids[who] = me.body.id;
  }
  await prisma.user.update({ where: { id: ids.super }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { id: ids.shops }, data: { isAdmin: true, adminRole: "SHOP_MANAGER" } });
  await prisma.user.update({ where: { id: ids.finance }, data: { isAdmin: true, adminRole: "FINANCE_MANAGER" } });
  await prisma.user.update({ where: { id: ids.support }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
});

afterAll(async () => {
  await prisma.adminAction.deleteMany({ where: { actorId: { in: Object.values(ids) } } });
  await prisma.user.deleteMany({ where: { email: { in: people.map(email) } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("staff roles", () => {
  it("reports the role with the account", async () => {
    const me = await request(app).get("/api/v1/me").set(auth("finance")).expect(200);
    expect(me.body).toMatchObject({ isAdmin: true, adminRole: "FINANCE_MANAGER" });
    const customer = await request(app).get("/api/v1/me").set(auth("customer")).expect(200);
    expect(customer.body).toMatchObject({ isAdmin: false, adminRole: null });
  });

  it("lets a shop manager manage shops but not products or money", async () => {
    await request(app).get("/api/v1/admin/sellers").set(auth("shops")).expect(200);
    const refused = await request(app).post("/api/v1/admin/products").set(auth("shops")).send({}).expect(403);
    expect(refused.body.error.code).toBe("FORBIDDEN_PERMISSION");
    await request(app).get("/api/v1/admin/finance").set(auth("shops")).expect(403);
  });

  it("lets a finance manager read money and refuse shop edits", async () => {
    await request(app).get("/api/v1/admin/finance").set(auth("finance")).expect(200);
    await request(app).get("/api/v1/admin/payouts").set(auth("finance")).expect(200);
    await request(app).patch(`/api/v1/admin/sellers/${ids.shops}`).set(auth("finance")).send({ city: "Kumasi" }).expect(403);
  });

  it("gives support read access only", async () => {
    await request(app).get("/api/v1/admin/orders").set(auth("support")).expect(200);
    await request(app).get("/api/v1/admin/users").set(auth("support")).expect(200);
    await request(app).patch(`/api/v1/admin/shipments/${ids.support}`).set(auth("support")).send({ status: "SHIPPED" }).expect(403);
    await request(app).post("/api/v1/admin/payouts").set(auth("support")).send({}).expect(403);
  });

  it("refuses role changes to anyone but a super admin", async () => {
    await request(app)
      .patch(`/api/v1/admin/users/${ids.customer}`)
      .set(auth("finance"))
      .send({ isAdmin: true, role: "FINANCE_MANAGER" })
      .expect(403);
  });

  it("applies a granted role on the next request and refuses it again after removal", async () => {
    await request(app).get("/api/v1/admin/products").set(auth("customer")).expect(403);

    const granted = await request(app)
      .patch(`/api/v1/admin/users/${ids.customer}`)
      .set(auth("super"))
      .send({ isAdmin: true, role: "PRODUCT_MANAGER" })
      .expect(200);
    expect(granted.body).toMatchObject({ isAdmin: true, adminRole: "PRODUCT_MANAGER" });
    await request(app).get("/api/v1/admin/products").set(auth("customer")).expect(200);

    const removed = await request(app)
      .patch(`/api/v1/admin/users/${ids.customer}`)
      .set(auth("super"))
      .send({ isAdmin: false })
      .expect(200);
    expect(removed.body).toMatchObject({ isAdmin: false, adminRole: null });
    await request(app).get("/api/v1/admin/products").set(auth("customer")).expect(403);
  });

  it("requires a role when granting access", async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/users/${ids.customer}`)
      .set(auth("super"))
      .send({ isAdmin: true })
      .expect(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("does not let a super admin change their own role", async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/users/${ids.super}`)
      .set(auth("super"))
      .send({ isAdmin: true, role: "SHOP_MANAGER" })
      .expect(409);
    expect(res.body.error.code).toBe("OWN_ROLE");
  });
});
