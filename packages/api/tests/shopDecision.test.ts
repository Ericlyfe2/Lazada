import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const email = `race-admin-${stamp}@lazaada.test`;
let shopId = "";

afterAll(async () => {
  await prisma.seller.deleteMany({ where: { id: shopId } });
  const admin = await prisma.user.findUnique({ where: { email } });
  if (admin) await prisma.adminAction.deleteMany({ where: { actorId: admin.id } });
  await prisma.user.deleteMany({ where: { email } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("two admins deciding on one shop", () => {
  it("refuses the decision made on a status that has since changed", async () => {
    const auth = { Authorization: `Bearer ${await signUp(email)}` };
    await request(app).get("/api/v1/me").set(auth).expect(200);
    await prisma.user.update({ where: { email }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
    shopId = (await prisma.seller.create({ data: { name: `Race ${stamp}`, slug: `race-${stamp}`, city: "Accra", status: "PENDING" } })).id;

    let rejecting!: Promise<request.Response>;
    // The other admin's approval holds the row while this rejection reads the old status.
    await prisma.$transaction(async (tx) => {
      await tx.seller.update({ where: { id: shopId }, data: { status: "APPROVED" } });
      rejecting = request(app).patch(`/api/v1/admin/sellers/${shopId}`).set(auth).send({ status: "REJECTED", reason: "No documents" }).then((r) => r);
      await new Promise((r) => setTimeout(r, 1000));
    }, { timeout: 10_000 });

    const res = await rejecting;
    expect(res.status).toBe(409);
    expect((await prisma.seller.findUniqueOrThrow({ where: { id: shopId } })).status).toBe("APPROVED");
  });
});
