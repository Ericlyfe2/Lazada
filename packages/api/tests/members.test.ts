import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp, usLocal, usPhone } from "./signUp.js";

/** Member accounts: wallet records, requests, permissions, internal notes, tickets and usernames. */
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const PASSWORD = "Passw0rd!23";
const api = (path: string) => `/api/v1${path}`;
const adminEmail = `mem-admin-${stamp}@lazaada.test`;
const supportEmail = `mem-support-${stamp}@lazaada.test`;

let admin: string;
let support: string;
let adminId: string;
let supportId: string;
const member = { id: "", cookie: "" };
const other = { id: "", cookie: "" };

const asAdmin = (verb: "get" | "post" | "patch" | "put", path: string, token = admin) => request(app)[verb](api(`/admin${path}`)).set({ Authorization: `Bearer ${token}` });
const asMember = (verb: "get" | "post", path: string, who = member) => request(app)[verb](api(path)).set("Cookie", who.cookie);

async function phoneMember(slot: number, firstName: string) {
  const phone = usPhone(stamp, slot);
  const res = await request(app).post(api("/auth/signup/phone")).send({ firstName, lastName: "Member", phone: usLocal(phone), password: PASSWORD }).expect(201);
  const cookie = ((res.headers["set-cookie"] as unknown as string[]) ?? []).find((c) => c.startsWith("lz_session="))!.split(";")[0]!;
  return { id: (await prisma.user.findUniqueOrThrow({ where: { phoneKey: phone } })).id, cookie };
}
const adjust = (body: Record<string, unknown>, id = member.id, token = admin) => asAdmin("post", `/users/${id}/wallet/adjustments`, token).send({ bucket: "CASH", reason: "test entry", key: randomUUID(), ...body });
const summary = async () => (await asAdmin("get", `/users/${member.id}`).expect(200)).body;

beforeAll(async () => {
  [admin, support] = await Promise.all([signUp(adminEmail), signUp(supportEmail)]);
  adminId = (await request(app).get(api("/me")).set({ Authorization: `Bearer ${admin}` }).expect(200)).body.id;
  supportId = (await request(app).get(api("/me")).set({ Authorization: `Bearer ${support}` }).expect(200)).body.id;
  await prisma.user.update({ where: { id: adminId }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { id: supportId }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
  Object.assign(member, await phoneMember(4, "Ama"));
  Object.assign(other, await phoneMember(5, "Kojo"));
});

afterAll(async () => {
  const userIds = [member.id, other.id];
  await prisma.walletTransaction.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.walletRequest.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: [adminId, supportId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [...userIds, adminId, supportId] } } });
  await prisma.$disconnect();
  redis.disconnect();
});

describe("member profile", () => {
  it("returns this member's own details with an empty wallet, and never a password hash", async () => {
    const d = await summary();
    expect(d).toMatchObject({ firstName: "Ama", canDeposit: true, canWithdraw: true, pendingRequests: 0, wallet: { balanceMinor: 0, depositsMinor: 0, withdrawalsMinor: 0, promoMinor: 0, heldMinor: 0 } });
    expect(d.walletCode).toMatch(/^LZD-WAL-\d+$/);
    expect(d.username).toBe(d.phone);
    const otherDetail = (await asAdmin("get", `/users/${other.id}`).expect(200)).body;
    expect(otherDetail.walletCode).not.toBe(d.walletCode);
    expect(JSON.stringify([d, otherDetail])).not.toMatch(/passwordHash|scrypt|\$2[aby]\$|argon/i);
  });

  it("saves a username, finds the account by it, and refuses a duplicate or a bad one", async () => {
    await asAdmin("patch", `/users/${member.id}/profile`).send({ username: `Ama.${stamp}` }).expect(200);
    expect((await summary()).username).toBe(`ama.${stamp}`);
    const found = (await asAdmin("get", `/users?q=ama.${stamp}`).expect(200)).body.items;
    expect(found.map((u: { id: string }) => u.id)).toEqual([member.id]);
    expect((await asAdmin("patch", `/users/${other.id}/profile`).send({ username: `ama.${stamp}` }).expect(409)).body.error.code).toBe("USERNAME_TAKEN");
    await asAdmin("patch", `/users/${other.id}/profile`).send({ username: "a b" }).expect(400);
  });

  it("keeps the phone sign-in when the form is saved unchanged, and refuses to replace it with a number that cannot sign in", async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { id: member.id } });
    await asAdmin("patch", `/users/${member.id}/profile`).send({ firstName: "Ama", phone: before.phone! }).expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).phoneKey).toBe(before.phoneKey);
    await asAdmin("patch", `/users/${member.id}/profile`).send({ phone: "0278245061" }).expect(400);
  });
});

describe("wallet adjustments", () => {
  it("credits and debits, and every total comes from the recorded entries", async () => {
    await adjust({ direction: "CREDIT", amount: "150.50" }).expect(201);
    await adjust({ direction: "DEBIT", amount: "20" }).expect(201);
    await adjust({ direction: "CREDIT", bucket: "PROMO", amount: "7.25" }).expect(201);
    const d = await summary();
    expect(d.wallet).toEqual({ balanceMinor: 13_050, depositsMinor: 0, withdrawalsMinor: 0, promoMinor: 725, heldMinor: 0 });
    const history = (await asAdmin("get", `/users/${member.id}/wallet`).expect(200)).body.transactions;
    expect(history).toHaveLength(3);
    expect(history[0]).toMatchObject({ reason: "test entry", by: adminEmail });
  });

  it("never lets a balance go below zero, cash or promo", async () => {
    expect((await adjust({ direction: "DEBIT", amount: "130.51" }).expect(409)).body.error.code).toBe("INSUFFICIENT_BALANCE");
    await adjust({ direction: "DEBIT", bucket: "PROMO", amount: "7.26" }).expect(409);
  });

  it("records a repeated submission once, even when both arrive together", async () => {
    const key = randomUUID();
    const send = () => adjust({ direction: "CREDIT", amount: "10", key });
    const both = await Promise.all([send(), send()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await prisma.walletTransaction.count({ where: { idempotencyKey: key } })).toBe(1);
    expect((await adjust({ direction: "CREDIT", amount: "11", key }).expect(409)).body.error.code).toBe("KEY_REUSED");
  });

  it("cannot overdraw with two debits at once", async () => {
    const balance = (await summary()).wallet.balanceMinor as number;
    const amount = (balance / 100).toFixed(2);
    const both = await Promise.all([adjust({ direction: "DEBIT", amount }), adjust({ direction: "DEBIT", amount })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await summary()).wallet.balanceMinor).toBe(0);
  });

  it("refuses bad amounts, a missing reason, your own wallet, and anyone without the permission", async () => {
    for (const amount of ["0", "-5", "1.234", "ten"]) await adjust({ direction: "CREDIT", amount }).expect(400);
    await adjust({ direction: "CREDIT", amount: "5", reason: "" }).expect(400);
    expect((await adjust({ direction: "CREDIT", amount: "5" }, adminId).expect(409)).body.error.code).toBe("OWN_ACCOUNT");
    await adjust({ direction: "CREDIT", amount: "5" }, member.id, support).expect(403);
    await request(app).post(api(`/admin/users/${member.id}/wallet/adjustments`)).set("Cookie", member.cookie).send({}).expect(403);
    await request(app).get(api(`/admin/users/${member.id}`)).expect(401);
    await adjust({ direction: "CREDIT", amount: "5" }, "no-such-user").expect(404);
  });
});

describe("member requests and permissions", () => {
  const ask = (kind: string, amount: string, who = member) => asMember("post", "/wallet/requests", who).send({ kind, amount, reference: "MoMo 12345", key: randomUUID() });
  const decide = (requestId: string, approve: boolean, id = member.id) => asAdmin("post", `/users/${id}/wallet/requests/${requestId}/decision`).send({ approve });
  const allow = (body: Record<string, boolean>) => asAdmin("patch", `/users/${member.id}/permissions`).send(body);

  it("changes nothing until staff approve, then records the deposit once", async () => {
    const r = (await ask("DEPOSIT", "40").expect(201)).body;
    expect(r.status).toBe("PENDING");
    let d = await summary();
    expect([d.wallet.balanceMinor, d.pendingRequests]).toEqual([0, 1]);
    await decide(r.id, true).expect(200);
    expect((await decide(r.id, true).expect(409)).body.error.code).toBe("ALREADY_DECIDED");
    d = await summary();
    expect(d.wallet).toMatchObject({ balanceMinor: 4000, depositsMinor: 4000 });
    expect(d.pendingRequests).toBe(0);
  });

  it("holds money asked for, so it cannot be asked for or debited twice", async () => {
    const r = (await ask("WITHDRAWAL", "30").expect(201)).body;
    expect((await summary()).wallet.heldMinor).toBe(3000);
    expect((await ask("WITHDRAWAL", "10.01").expect(409)).body.error.code).toBe("INSUFFICIENT_BALANCE");
    await adjust({ direction: "DEBIT", amount: "10.01" }).expect(409);
    // another member's address cannot be used to decide it
    await decide(r.id, true, other.id).expect(404);
    await decide(r.id, true).expect(200);
    expect((await summary()).wallet).toMatchObject({ balanceMinor: 1000, withdrawalsMinor: 3000, heldMinor: 0 });
  });

  it("enforces the two permissions on the server", async () => {
    await allow({ canDeposit: false, canWithdraw: false }).expect(200);
    expect((await ask("DEPOSIT", "5").expect(403)).body.error.code).toBe("DEPOSITS_DISABLED");
    expect((await ask("WITHDRAWAL", "5").expect(403)).body.error.code).toBe("WITHDRAWALS_DISABLED");
    expect((await asMember("get", "/wallet").expect(200)).body).toMatchObject({ canDeposit: false, canWithdraw: false });
    await allow({ canDeposit: true }).expect(200);
    const r = (await ask("DEPOSIT", "5").expect(201)).body;
    // switched off again while the request was waiting
    await allow({ canDeposit: false }).expect(200);
    await decide(r.id, true).expect(409);
    await decide(r.id, false).expect(200);
    await asAdmin("patch", `/users/${member.id}/permissions`, support).send({ canDeposit: true }).expect(403);
    await allow({} as Record<string, boolean>).expect(400);
    await allow({ canDeposit: true, canWithdraw: true }).expect(200);
  });

  it("shows a member only their own wallet, without staff identities", async () => {
    const mine = (await asMember("get", "/wallet").expect(200)).body;
    expect(mine.transactions.length).toBeGreaterThan(0);
    expect(mine.transactions.every((t: { by: string | null }) => t.by === null)).toBe(true);
    expect((await asMember("get", "/wallet", other).expect(200)).body.transactions).toEqual([]);
    await request(app).get(api("/wallet")).expect(401);
  });

  it("shuts a suspended member out, and lets them back in after reactivation", async () => {
    await asAdmin("patch", `/users/${other.id}/status`).send({ status: "SUSPENDED", reason: "test" }).expect(200);
    await asMember("get", "/wallet", other).expect(401);
    await asAdmin("patch", `/users/${other.id}/status`).send({ status: "ACTIVE" }).expect(200);
    const login = await request(app).post(api("/auth/login/phone")).send({ phone: usLocal(usPhone(stamp, 5)), password: PASSWORD }).expect(200);
    other.cookie = ((login.headers["set-cookie"] as unknown as string[]) ?? []).find((c) => c.startsWith("lz_session="))!.split(";")[0]!;
    await asMember("get", "/wallet", other).expect(200);
    const log = (await asAdmin("get", `/users/${other.id}`).expect(200)).body.recentSecurityActions;
    expect(log.some((a: { action: string }) => a.action === `PATCH /users/${other.id}/status`)).toBe(true);
  });
});

describe("internal note", () => {
  it("is saved for staff who manage accounts, and reaches nobody else", async () => {
    const secret = `private remark ${stamp}`;
    await asAdmin("put", `/users/${member.id}/note`).send({ note: secret }).expect(200);
    expect((await asAdmin("get", `/users/${member.id}/note`).expect(200)).body.note).toBe(secret);
    await asAdmin("get", `/users/${member.id}/note`, support).expect(403);
    await asMember("get", `/admin/users/${member.id}/note`).expect(403);
    for (const path of ["/me", "/wallet", "/support/tickets"]) expect(JSON.stringify((await asMember("get", path).expect(200)).body)).not.toContain(secret);
    expect(JSON.stringify((await asAdmin("get", `/users/${member.id}`, support).expect(200)).body)).not.toContain(secret);
    const logged = await prisma.adminAction.findMany({ where: { actorId: adminId, entityId: member.id } });
    expect(JSON.stringify(logged)).not.toContain(secret);
  });
});

describe("support tickets", () => {
  it("runs a conversation between the member and staff, private to that member", async () => {
    const t = (await asMember("post", "/support/tickets").send({ subject: "Where is my order", body: "It has not arrived." }).expect(201)).body;
    expect(t).toMatchObject({ status: "OPEN", messages: [{ fromStaff: false, body: "It has not arrived." }] });
    await asMember("post", `/support/tickets/${t.id}/messages`, other).send({ body: "mine now" }).expect(404);
    expect((await asMember("get", "/support/tickets", other).expect(200)).body.items).toEqual([]);
    await asAdmin("post", `/users/${other.id}/tickets/${t.id}/messages`).send({ body: "wrong member" }).expect(404);
    const answered = (await asAdmin("post", `/users/${member.id}/tickets/${t.id}/messages`, support).send({ body: "It ships today." }).expect(201)).body;
    expect(answered.status).toBe("ANSWERED");
    expect((await asAdmin("patch", `/users/${member.id}/tickets/${t.id}`, support).send({ status: "CLOSED" }).expect(200)).body.status).toBe("CLOSED");
    const mine = (await asMember("get", "/support/tickets").expect(200)).body.items[0];
    expect(mine.messages.map((m: { fromStaff: boolean }) => m.fromStaff)).toEqual([false, true]);
  });
});
