import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp } from "./signUp.js";

const app = createApp();
const stamp = Date.now();
const emails = ["admin", "shopper"].map((n) => `au-${n}-${stamp}@lazaada.test`);
const as = (token: string) => (verb: "get" | "post" | "patch" | "delete", path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let shopper: ReturnType<typeof as>;
let adminId = "";
let categoryId = "";

beforeAll(async () => {
  [admin, shopper] = (await Promise.all(emails.map(signUp))).map(as) as [typeof admin, typeof admin];
  for (const who of [admin, shopper]) await who("get", "/me").expect(200);
  adminId = (await prisma.user.update({ where: { email: emails[0]! }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } })).id;
});

afterAll(async () => {
  await prisma.category.deleteMany({ where: { id: categoryId } });
  await prisma.adminAction.deleteMany({ where: { actorId: adminId } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
  redis.disconnect();
});

type Entry = { admin: string; action: string; changes: unknown; status: number | null };
const mine = async (): Promise<Entry[]> =>
  (await admin("get", "/admin/activity").expect(200)).body.items.filter((e: Entry) => e.admin === emails[0]);

describe("admin activity log", () => {
  it("records who changed what, and whether it worked", async () => {
    categoryId = (await admin("post", "/admin/categories").send({ name: `Audit ${stamp}` }).expect(201)).body.id;
    await admin("patch", `/admin/categories/${categoryId}`).send({ sort: 5 }).expect(200);
    await admin("patch", `/admin/users/${adminId}`).send({ isAdmin: false }).expect(409);

    // the outcome is written just after the response is sent
    await expect.poll(async () => (await mine()).map((e) => [e.action, e.status])).toEqual([
      [`PATCH /users/${adminId}`, 409],
      [`PATCH /categories/${categoryId}`, 200],
      ["POST /categories", 201],
    ]);
    expect((await mine())[1]!.changes).toEqual({ sort: 5 });
  });

  it("records reading nothing, and nothing from people who are not admins", async () => {
    const before = await prisma.adminAction.count();
    await admin("get", "/admin/overview").expect(200);
    await shopper("post", "/admin/categories").send({ name: "No" }).expect(403);
    expect(await prisma.adminAction.count()).toBe(before);
    await shopper("get", "/admin/activity").expect(403);
  });
});
