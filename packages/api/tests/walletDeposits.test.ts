import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { recoverDeposits } from "../src/modules/members/deposits.js";
import { startFakeZazapay, type FakeZazapay } from "../../../scripts/fake-zazapay.mjs";
import { signUp } from "./signUp.js";

/**
 * Adding money to the member wallet with crypto, end to end against the local ZazaPay stand-in. The rule under test: the wallet
 * gains exactly the cedis asked for, once, and only after ZazaPay itself says the whole amount arrived.
 */
const app = createApp();
const stamp = Date.now();
const emails = { admin: `dep-admin-${stamp}@lazaada.test`, member: `dep-member-${stamp}@lazaada.test`, other: `dep-other-${stamp}@lazaada.test` };
const ENV: Record<string, string> = { PAYMENTS_LIVE: "true", ZAZAPAY_API_KEY: "sk_live_test_zazapay", ZAZAPAY_WEBHOOK_SECRET: "zaza-test-secret" };
const ids = { admin: "", member: "", other: "" };
type Verb = "get" | "post" | "patch";
const as = (token: string) => (verb: Verb, path: string) => request(app)[verb](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);
let admin: ReturnType<typeof as>;
let member: ReturnType<typeof as>;
let other: ReturnType<typeof as>;
let zaza: FakeZazapay;
let shop: Server;

const wipe = async () => {
  const userId = { in: Object.values(ids) };
  await prisma.walletTransaction.deleteMany({ where: { userId } });
  await prisma.walletDeposit.deleteMany({ where: { userId } });
};

beforeAll(async () => {
  shop = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
  zaza = await startFakeZazapay(0, { shopUrl: `http://localhost:${(shop.address() as AddressInfo).port}` });
  Object.assign(process.env, ENV, { ZAZAPAY_API_BASE_URL: zaza.url });
  [admin, member, other] = (await Promise.all(Object.values(emails).map(signUp))).map(as) as [typeof admin, typeof admin, typeof admin];
  ids.admin = (await admin("get", "/me").expect(200)).body.id;
  ids.member = (await member("get", "/me").expect(200)).body.id;
  ids.other = (await other("get", "/me").expect(200)).body.id;
  await prisma.user.update({ where: { id: ids.admin }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
});
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await prisma.adminAction.deleteMany({ where: { actorId: { in: Object.values(ids) } } });
  await prisma.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
  await zaza.close();
  await new Promise<void>((r) => shop.close(() => r()));
  for (const name of [...Object.keys(ENV), "ZAZAPAY_API_BASE_URL"]) delete process.env[name];
  await prisma.$disconnect();
  redis.disconnect();
});

const start = (body: Record<string, unknown> = {}, who = member) => who("post", "/wallet/deposits").send({ amount: "1000.00", coin: "USDT_TRON", key: randomUUID(), ...body });
const started = async (body: Record<string, unknown> = {}) => (await start(body).expect(201)).body as { id: string; reference: string; status: string; payment: { address: string; amount: string; remaining: string } };
const refresh = async (id: string) => (await member("post", `/wallet/deposits/${id}/refresh`).expect(200)).body;
const paid = (ref: string, part = 1) => zaza.receive(ref, zaza.find(ref)!.pay * part);
const told = (ref: string, event = "tenant.payment.confirmed", options?: Parameters<FakeZazapay["webhook"]>[2]) => zaza.webhook(event, zaza.lookupView(zaza.find(ref)!), options);
const balance = async () => (await member("get", "/wallet").expect(200)).body.summary.balanceMinor as number;
const credits = (id: string) => prisma.walletTransaction.findMany({ where: { idempotencyKey: `deposit:${id}` } });
const row = (id: string) => prisma.walletDeposit.findUniqueOrThrow({ where: { id }, include: { events: { orderBy: { createdAt: "asc" } } } });
const decide = (id: string, approve: boolean, who = admin, note = "checked with ZazaPay") => who("post", `/admin/users/${ids.member}/wallet/deposits/${id}/decision`).send({ approve, note });

describe("starting a deposit", () => {
  it("asks ZazaPay for exactly that many cedis and returns an address, without touching the balance", async () => {
    const d = await started();
    expect(d).toMatchObject({ status: "PENDING", amountMinor: 100_000, reference: expect.stringMatching(/^DEP-/), payment: { amount: "86.67935", remaining: "86.67935", address: zaza.find(d.reference)!.address } });
    expect(zaza.state.created.at(-1)).toEqual({ reference: d.reference, asset: "USDT", chain: "TRON", amount: 1000, amount_currency: "GHS" });
    expect(await balance()).toBe(0);
    expect((await member("get", "/wallet/deposits").expect(200)).body).toMatchObject({ available: true, items: [{ id: d.id }] });
  });

  it("gives the same deposit for the same click, and refuses that key for another amount", async () => {
    const key = randomUUID();
    const [a, b] = await Promise.all([start({ key }), start({ key })]);
    expect(a.body.id).toBe(b.body.id);
    expect(await prisma.walletDeposit.count({ where: { userId: ids.member } })).toBe(1);
    expect((await start({ key, amount: "2000" }).expect(409)).body.error.code).toBe("KEY_REUSED");
    expect((await start({ key }, other).expect(409)).body.error.code).toBe("KEY_REUSED");
  });

  it("refuses a caller who is not signed in, bad amounts, unknown coins and extra fields", async () => {
    await request(app).post("/api/v1/wallet/deposits").send({ amount: "1000", coin: "USDT_TRON", key: randomUUID() }).expect(401);
    for (const bad of [{ amount: "0" }, { amount: "-5" }, { amount: "10.999" }, { coin: "BTC" }, { status: "SUCCESSFUL" }, { userId: ids.other }]) await start(bad).expect(400);
  });

  it("refuses less than 50 dollars' worth, says the least, and shows no address", async () => {
    const res = await start({ amount: "500" }).expect(400);
    expect(res.body.error).toMatchObject({ code: "DEPOSIT_TOO_SMALL", message: expect.stringContaining("577") });
    expect(JSON.stringify(res.body)).not.toContain("TFake");
    expect((await prisma.walletDeposit.findFirstOrThrow({ where: { userId: ids.member } })).status).toBe("FAILED");
  });

  it("is refused when the member's deposits are turned off, or ZazaPay has no keys", async () => {
    await prisma.user.update({ where: { id: ids.member }, data: { canDeposit: false } });
    expect((await start().expect(403)).body.error.code).toBe("DEPOSITS_DISABLED");
    await prisma.user.update({ where: { id: ids.member }, data: { canDeposit: true } });
    delete process.env["ZAZAPAY_API_KEY"];
    try {
      expect((await start().expect(409)).body.error.code).toBe("DEPOSITS_UNAVAILABLE");
      expect((await member("get", "/wallet/deposits").expect(200)).body.available).toBe(false);
    } finally { process.env["ZAZAPAY_API_KEY"] = ENV["ZAZAPAY_API_KEY"]; }
  });

  it("allows 5 open deposits, not more", async () => {
    for (let i = 0; i < 5; i += 1) await started();
    expect((await start().expect(409)).body.error.code).toBe("TOO_MANY_PENDING");
  });

  it("fails cleanly when ZazaPay refuses, and survives one lost answer", async () => {
    zaza.state.failCreate.push(400);
    await start().expect(502);
    expect((await prisma.walletDeposit.findFirstOrThrow({ where: { userId: ids.member } })).status).toBe("FAILED");
    zaza.state.failCreate.push(502);
    const d = await started();
    expect(d.payment.address).toBe(zaza.find(d.reference)!.address);
  });

  it("shows no address when ZazaPay's cedi price cannot be right", async () => {
    zaza.state.ghsRate = 1;
    try { await start().expect(502); } finally { zaza.state.ghsRate = 0.08667935; }
    expect((await prisma.walletDeposit.findFirstOrThrow({ where: { userId: ids.member } })).address).toBeNull();
  });
});

describe("crediting", () => {
  it("credits exactly the cedis asked for, once, and shows it in the history", async () => {
    const d = await started();
    paid(d.reference);
    expect(await told(d.reference)).toBe(200);
    expect(await balance()).toBe(100_000);
    const [credit, ...more] = await credits(d.id);
    expect(more).toEqual([]);
    expect(credit).toMatchObject({ kind: "DEPOSIT", amountMinor: 100_000n, userId: ids.member });
    const w = (await member("get", "/wallet").expect(200)).body;
    expect(w.transactions).toHaveLength(1);
    expect(w.transactions[0].reason).toContain(d.reference);
    const saved = await row(d.id);
    expect(saved).toMatchObject({ status: "SUCCESSFUL", providerReference: zaza.find(d.reference)!.id });
    expect(saved.events.map((e) => e.status)).toEqual(["PENDING", "PENDING", "SUCCESSFUL"]);
    expect(await prisma.notification.count({ where: { userId: ids.member, kind: "WALLET_DEPOSIT" } })).toBe(1);
  });

  it("credits once when the same confirmation arrives many times at once, with refreshes alongside", async () => {
    const d = await started();
    paid(d.reference);
    await Promise.all([...Array.from({ length: 6 }, () => told(d.reference)), refresh(d.id), refresh(d.id), refresh(d.id)]);
    expect(await credits(d.id)).toHaveLength(1);
    expect(await balance()).toBe(100_000);
  });

  it("credits nothing for a pending payment, whatever a signed message claims", async () => {
    const d = await started();
    const lie = { ...zaza.lookupView(zaza.find(d.reference)!), status: "confirmed", received_amount: "999.000000" };
    expect(await zaza.webhook("tenant.payment.confirmed", lie)).toBe(200);
    expect(await refresh(d.id)).toMatchObject({ status: "PENDING" });
    expect(await balance()).toBe(0);
  });

  it("refuses a bad or old signature", async () => {
    const d = await started();
    paid(d.reference);
    expect(await told(d.reference, "tenant.payment.confirmed", { signature: "0".repeat(64) })).toBe(401);
    expect(await told(d.reference, "tenant.payment.confirmed", { timestamp: Math.floor(Date.now() / 1000) - 600 })).toBe(401);
    expect(await balance()).toBe(0);
  });

  it("waits for the rest of a part payment, and credits when it is complete", async () => {
    const d = await started();
    paid(d.reference, 0.25);
    await told(d.reference, "tenant.payment.underpaid");
    expect(await refresh(d.id)).toMatchObject({ status: "PROCESSING", payment: { remaining: "65.009512" } });
    expect(await balance()).toBe(0);
    await member("post", `/wallet/deposits/${d.id}/cancel`).expect(409);
    paid(d.reference, 0.75);
    await told(d.reference);
    expect(await balance()).toBe(100_000);
  });

  it("asks for the message again when ZazaPay cannot be read, then credits", async () => {
    const d = await started();
    paid(d.reference);
    zaza.state.failLookup = 1;
    expect(await told(d.reference)).toBe(500);
    expect(await balance()).toBe(0);
    expect(await told(d.reference)).toBe(200);
    expect(await balance()).toBe(100_000);
  });

  it("an older message after the confirmation changes nothing, and extra money adds nothing", async () => {
    const d = await started();
    const early = { ...zaza.lookupView(zaza.find(d.reference)!), status: "underpaid", received_amount: "1.000000" };
    paid(d.reference);
    await told(d.reference);
    await zaza.webhook("tenant.payment.underpaid", early);
    zaza.receive(d.reference, 10);
    await told(d.reference, "tenant.payment.overpaid");
    expect((await row(d.id)).status).toBe("SUCCESSFUL");
    expect((await row(d.id)).receivedUnits).toBe(96_679_350n);
    expect(await balance()).toBe(100_000);
  });
});

describe("money that needs a person", () => {
  it.each([
    ["another currency", { currency: "USD" }],
    ["another price", { price: 900 }],
    ["fewer coins than it asked for", { received: 40 }],
    ["another coin", { asset: "USDC" }],
  ])("is not credited when ZazaPay confirms %s", async (_what, change) => {
    const d = await started();
    paid(d.reference);
    Object.assign(zaza.find(d.reference)!, change);
    await told(d.reference);
    expect((await row(d.id)).status).toBe("REVIEW");
    expect(await balance()).toBe(0);
    expect(await prisma.notification.count({ where: { userId: ids.admin, kind: "WALLET_REVIEW", body: { contains: d.reference } } })).toBe(1);
  });

  it("goes to review when it comes after a cancellation; staff approve it and it is credited once", async () => {
    const d = await started();
    expect((await member("post", `/wallet/deposits/${d.id}/cancel`).expect(200)).body).toMatchObject({ status: "CANCELLED", payment: null });
    paid(d.reference);
    await told(d.reference);
    expect(await refresh(d.id)).toMatchObject({ status: "REVIEW", payment: null });
    expect(await balance()).toBe(0);
    await decide(d.id, true, member).expect(403);
    const both = await Promise.all([decide(d.id, true), decide(d.id, true)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await told(d.reference);
    expect(await credits(d.id)).toHaveLength(1);
    expect(await balance()).toBe(100_000);
  });

  it("cannot be approved with only part of the money; closed by staff, it opens again if more arrives", async () => {
    const d = await started();
    await member("post", `/wallet/deposits/${d.id}/cancel`).expect(200);
    paid(d.reference, 0.5);
    await told(d.reference, "tenant.payment.underpaid");
    expect((await decide(d.id, true).expect(409)).body.error.code).toBe("NOT_FULLY_PAID");
    await decide(d.id, false).expect(200);
    await refresh(d.id);
    expect((await row(d.id)).status).toBe("REJECTED");
    paid(d.reference, 0.5);
    await told(d.reference);
    expect((await row(d.id)).status).toBe("REVIEW");
    expect(await balance()).toBe(0);
  });

  it("waits for staff when deposits were turned off after it started", async () => {
    const d = await started();
    await prisma.user.update({ where: { id: ids.member }, data: { canDeposit: false } });
    paid(d.reference);
    await told(d.reference);
    await prisma.user.update({ where: { id: ids.member }, data: { canDeposit: true } });
    expect((await row(d.id)).status).toBe("REVIEW");
  });

  it("staff cannot approve their own deposit", async () => {
    const d = (await start({}, admin).expect(201)).body;
    await prisma.walletDeposit.update({ where: { id: d.id }, data: { status: "REVIEW" } });
    expect((await admin("post", `/admin/users/${ids.admin}/wallet/deposits/${d.id}/decision`).send({ approve: true }).expect(409)).body.error.code).toBe("OWN_ACCOUNT");
  });
});

describe("time and missed messages", () => {
  const age = (id: string) => prisma.walletDeposit.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

  it("closes an unpaid deposit after its time, and money after that goes to review", async () => {
    const d = await started();
    await age(d.id);
    expect(await refresh(d.id)).toMatchObject({ status: "EXPIRED", payment: null });
    paid(d.reference);
    await recoverDeposits();
    expect((await row(d.id)).status).toBe("REVIEW");
    expect(await balance()).toBe(0);
  });

  it.each([["expired", "EXPIRED"], ["failed", "FAILED"]] as const)("closes a deposit ZazaPay ended as %s, and money in it goes to review", async (status, ours) => {
    const empty = await started();
    zaza.find(empty.reference)!.status = status;
    await told(empty.reference, `tenant.payment.${status}`);
    expect(await refresh(empty.id)).toMatchObject({ status: ours, payment: null });
    const part = await started();
    paid(part.reference, 0.5);
    zaza.find(part.reference)!.status = status;
    await told(part.reference, `tenant.payment.${status}`);
    expect((await row(part.id)).status).toBe("REVIEW");
    expect(await balance()).toBe(0);
  });

  it("the daily run credits one that was paid in time but never reported", async () => {
    const d = await started();
    paid(d.reference);
    zaza.find(d.reference)!.updatedAt = new Date(Date.now() - 120_000).toISOString();
    await age(d.id);
    expect((await recoverDeposits()).credited).toBe(1);
    expect(await balance()).toBe(100_000);
    expect((await recoverDeposits()).credited).toBe(0);
    expect(await balance()).toBe(100_000);
  });

  it("reports a paid deposit whose answer cannot be read, instead of leaving it unnoticed", async () => {
    const d = await started();
    paid(d.reference);
    Object.assign(zaza.find(d.reference)!, { currency: undefined });
    expect(await recoverDeposits()).toMatchObject({ credited: 0, unreadable: 1 });
    expect(await balance()).toBe(0);
  });

  it("nobody can read, refresh or cancel another member's deposit", async () => {
    const d = await started();
    await other("get", `/wallet/deposits/${d.id}`).expect(404);
    await other("post", `/wallet/deposits/${d.id}/refresh`).expect(404);
    await other("post", `/wallet/deposits/${d.id}/cancel`).expect(404);
    expect((await other("get", "/wallet/deposits").expect(200)).body.items).toEqual([]);
  });
});
