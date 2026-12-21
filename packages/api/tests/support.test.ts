import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import request from "supertest";
import webpush from "web-push";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SUPPORT_PHONE_DISPLAY, SUPPORT_TEL_URL, SUPPORT_WHATSAPP_URL } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { escalate } from "../src/modules/support/service.js";
import { processWhatsAppQueue } from "../src/modules/support/whatsapp.js";
import { twilioSignature } from "../src/modules/support/voice.js";
import { signUp } from "./signUp.js";

/**
 * Customer support: conversations, guests, attachments, receipts, staff work, notifications, WhatsApp and voice.
 * WhatsApp, push and Twilio run against local stand-ins (SIMULATED); no real provider is contacted.
 */
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const api = (path: string) => `/api/v1${path}`;
const emails = ["customer", "other", "agent", "agent2", "orders", "boss"].map((n) => `sup-${n}-${stamp}@lazaada.test`);
const names = ["customer", "other", "agent", "agent2", "orders", "boss"] as const;
const tok: Record<string, string> = {};
const ids = {} as Record<(typeof names)[number], string>;

const as = (who: (typeof names)[number]) => ({ Authorization: `Bearer ${tok[who]}` });
const env = process.env as Record<string, string | undefined>;
const saved = { ...env };

const start = (who: "customer" | "other", over: Record<string, unknown> = {}) =>
  request(app).post(api("/support/conversations")).set(as(who)).send({ subject: "Where is my parcel", body: "It has not arrived yet.", category: "DELIVERY", clientId: randomUUID(), ...over });
const reply = (id: string, body: string, who: "agent" | "agent2" = "agent", clientId = randomUUID()) =>
  request(app).post(api(`/admin/support/conversations/${id}/messages`)).set(as(who)).send({ body, clientId });
const thread = (id: string, who: (typeof names)[number], after?: string) =>
  request(app).get(api(`/support/conversations/${id}${after ? `?after=${encodeURIComponent(after)}` : ""}`)).set(as(who));
const staffThread = (id: string, who: "agent" | "agent2" = "agent") => request(app).get(api(`/admin/support/conversations/${id}`)).set(as(who));

/** A local stand-in for the WhatsApp Graph API and for browser push services. Records what it was sent. */
let fake: Server;
let fakePort = 0;
const received: { path: string; body: string; headers: Record<string, string | string[] | undefined> }[] = [];
let pushAnswer = 201;
let graphAnswer: { status: number; body: object } | null = null;
/** A channel works only when set up and switched on; tests switch it on directly, as staff would after a check. */
const switchOn = (channel: "WHATSAPP" | "VOICE" | "PUSH") =>
  prisma.communicationChannelState.upsert({ where: { channel }, create: { channel, enabled: true }, update: { enabled: true } });

beforeAll(async () => {
  for (const [i, n] of names.entries()) tok[n] = await signUp(emails[i]!);
  for (const n of names) ids[n] = (await request(app).get(api("/me")).set(as(n)).expect(200)).body.id;
  await prisma.user.update({ where: { id: ids["agent"] }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
  await prisma.user.update({ where: { id: ids["agent2"] }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
  await prisma.user.update({ where: { id: ids["orders"] }, data: { isAdmin: true, adminRole: "ORDER_MANAGER" } });
  await prisma.user.update({ where: { id: ids["boss"] }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  fake = createServer((req, res) => {
    let body = "";
    req.setEncoding("latin1");
    req.on("data", (c: string) => (body += c));
    req.on("end", () => {
      received.push({ path: req.url ?? "", body, headers: req.headers });
      if (req.url?.startsWith("/push/")) { res.writeHead(pushAnswer).end(); return; }
      if (graphAnswer) { res.writeHead(graphAnswer.status, { "content-type": "application/json" }).end(JSON.stringify(graphAnswer.body)); return; }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, r));
  fakePort = (fake.address() as { port: number }).port;
});

afterEach(async () => {
  for (const k of Object.keys(env)) if (!(k in saved)) delete env[k];
  Object.assign(env, saved);
  received.length = 0;
  pushAnswer = 201;
  graphAnswer = null;
  await prisma.communicationChannelState.deleteMany({});
});

afterAll(async () => {
  const people = Object.values(ids);
  await prisma.supportTicket.deleteMany({ where: { OR: [{ userId: { in: people } }, { guestEmail: { contains: stamp } }, { waId: { startsWith: `1555${stamp.slice(0, 3)}` } }] } });
  await prisma.whatsAppEvent.deleteMany({ where: { id: { contains: stamp } } });
  await prisma.whatsAppOutbound.deleteMany({ where: { to: { startsWith: `1555${stamp.slice(0, 3)}` } } });
  await prisma.adminAction.deleteMany({ where: { actorId: { in: people } } });
  await prisma.user.deleteMany({ where: { id: { in: people } } });
  await new Promise((r) => fake.close(r));
  await prisma.$disconnect();
  redis.disconnect();
});

describe("contact details", () => {
  it("offers the one official number, its WhatsApp and phone links, and says what is not set up", async () => {
    const c = (await request(app).get(api("/support/config")).expect(200)).body;
    expect(c).toMatchObject({ phoneDisplay: "+1 (571) 504-1126", telUrl: "tel:+15715041126", whatsappUrl: "https://wa.me/15715041126", voice: false, push: { configured: false, publicKey: null } });
    expect([SUPPORT_PHONE_DISPLAY, SUPPORT_TEL_URL, SUPPORT_WHATSAPP_URL]).toEqual([c.phoneDisplay, c.telUrl, c.whatsappUrl]);
    expect(typeof c.availability.open).toBe("boolean");
    if (!c.availability.open) expect(c.availability.agentOnline).toBe(false);
  });
});

describe("a customer and an agent", () => {
  let id = "";

  it("starts a conversation with a reference and an automatic acknowledgement, once per click", async () => {
    const clientId = randomUUID();
    const t = (await start("customer", { clientId }).expect(201)).body;
    id = t.conversation.id;
    expect(t.conversation.reference).toMatch(/^LZD-SUP-\d{6}$/);
    expect(t.conversation).toMatchObject({ status: "WAITING_SUPPORT", channel: "CHAT", category: "DELIVERY" });
    expect(t.messages.map((m: { kind: string }) => m.kind)).toEqual(["MESSAGE", "AUTO"]);
    expect(t.messages[1].body).toContain(t.conversation.reference);
    expect(t.messages[1].author).toContain("automatic");
    expect(t.recoveryCode).toBeUndefined();
    const again = (await start("customer", { clientId }).expect(201)).body;
    expect(again.conversation.id).toBe(id);
    expect(await prisma.supportTicket.count({ where: { userId: ids["customer"] } })).toBe(1);
  });

  it("shows up for an agent as unread and unassigned, with an in-app alert", async () => {
    const list = (await request(app).get(api("/admin/support/conversations?filter=unassigned")).set(as("agent")).expect(200)).body;
    const row = list.items.find((c: { id: string }) => c.id === id);
    expect(row).toMatchObject({ unread: 1, agent: null, customer: { email: emails[0], userId: ids["customer"] } });
    const alerts = (await request(app).get(api("/notifications")).set(as("agent")).expect(200)).body;
    expect(alerts.items[0]).toMatchObject({ link: `/admin/support?c=${id}`, read: false });
    expect(alerts.unread).toBeGreaterThan(0);
    expect((await request(app).get(api(`/admin/support/conversations?q=${row.reference}`)).set(as("agent")).expect(200)).body.items.map((c: { id: string }) => c.id)).toEqual([id]);
  });

  it("marks the customer's message delivered when an agent's screen fetches it and read when they open it", async () => {
    const own = () => thread(id, "customer").expect(200).then((r) => r.body.messages[0].state);
    expect(await own()).toBe("sent");
    await staffThread(id).expect(200);
    expect(await own()).toBe("delivered");
    await request(app).post(api(`/admin/support/conversations/${id}/read`)).set(as("agent")).expect(204);
    expect(await own()).toBe("read");
  });

  it("shows the other side typing for a few seconds", async () => {
    await request(app).post(api(`/support/conversations/${id}/typing`)).set(as("customer")).expect(204);
    expect((await staffThread(id).expect(200)).body.otherTyping).toBe(true);
    expect((await thread(id, "customer").expect(200)).body.otherTyping).toBe(false);
  });

  it("delivers an agent's reply to the customer's next fetch, assigns the agent, and alerts the customer", async () => {
    const before = (await thread(id, "customer").expect(200)).body.cursor;
    const r = (await reply(id, "It ships today.").expect(201)).body;
    expect(r).toMatchObject({ fromStaff: true, kind: "MESSAGE", body: "It ships today.", state: "sent" });
    const after = (await thread(id, "customer", before).expect(200)).body;
    expect(after.messages.map((m: { body: string }) => m.body)).toEqual(["It ships today."]);
    expect(after.conversation).toMatchObject({ status: "WAITING_CUSTOMER", agent: expect.any(String), unread: 1 });
    const t = await prisma.supportTicket.findUniqueOrThrow({ where: { id } });
    expect(t.assigneeId).toBe(ids["agent"]);
    expect(t.firstResponseAt).not.toBeNull();
    const mine = (await request(app).get(api("/notifications")).set(as("customer")).expect(200)).body;
    expect(mine.items[0]).toMatchObject({ link: `/support?c=${id}`, body: "It ships today.", read: false });
    await request(app).post(api(`/support/conversations/${id}/read`)).set(as("customer")).expect(204);
    expect((await request(app).get(api("/notifications")).set(as("customer")).expect(200)).body.unread).toBe(0);
  });

  it("saves a message sent twice (a retry after a dropped connection) only once", async () => {
    const clientId = randomUUID();
    const send = () => request(app).post(api(`/support/conversations/${id}/messages`)).set(as("customer")).send({ body: "Thanks!", clientId });
    const both = await Promise.all([send(), send()]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]!.body.id).toBe(both[1]!.body.id);
    expect(await prisma.supportMessage.count({ where: { ticketId: id, clientId } })).toBe(1);
  });

  it("keeps internal notes from the customer, and their text out of the activity log", async () => {
    await request(app).post(api(`/admin/support/conversations/${id}/notes`)).set(as("agent")).send({ body: `private ${stamp}`, clientId: randomUUID() }).expect(201);
    expect(JSON.stringify((await thread(id, "customer").expect(200)).body)).not.toContain(`private ${stamp}`);
    expect(JSON.stringify((await request(app).get(api("/support/conversations")).set(as("customer")).expect(200)).body)).not.toContain(`private ${stamp}`);
    expect((await staffThread(id).expect(200)).body.messages.some((m: { kind: string }) => m.kind === "NOTE")).toBe(true);
    const logged = await prisma.adminAction.findMany({ where: { actorId: ids["agent"] } });
    expect(JSON.stringify(logged)).not.toContain(`private ${stamp}`);
    expect(JSON.stringify(logged)).not.toContain("It ships today.");
  });

  it("refuses anyone else", async () => {
    await thread(id, "other").expect(404);
    await request(app).post(api(`/support/conversations/${id}/messages`)).set(as("other")).send({ body: "hi", clientId: randomUUID() }).expect(404);
    await request(app).get(api(`/support/conversations/${id}`)).expect(404);
    await request(app).get(api("/admin/support/conversations")).set(as("customer")).expect(403);
    await request(app).get(api("/admin/support/conversations")).set(as("orders")).expect(403);
    await request(app).get(api("/admin/support/conversations")).expect(401);
    expect((await request(app).get(api("/support/conversations")).set(as("other")).expect(200)).body.items).toEqual([]);
  });

  it("lets an agent assign, prioritise and resolve; the customer is told, can rate, and a closed chat takes no messages", async () => {
    await request(app).patch(api(`/admin/support/conversations/${id}`)).set(as("agent")).send({ assigneeId: ids["orders"] }).expect(400);
    await request(app).patch(api(`/admin/support/conversations/${id}`)).set(as("agent")).send({ assigneeId: ids["agent2"], priority: "HIGH" }).expect(200);
    expect((await request(app).get(api("/notifications")).set(as("agent2")).expect(200)).body.items[0].title).toContain("Assigned to you");
    await request(app).post(api(`/support/conversations/${id}/rating`)).set(as("customer")).send({ rating: 5 }).expect(409);
    await request(app).patch(api(`/admin/support/conversations/${id}`)).set(as("agent2")).send({ status: "RESOLVED" }).expect(200);
    const seen = (await thread(id, "customer").expect(200)).body;
    expect(seen.conversation.status).toBe("RESOLVED");
    expect(seen.messages.at(-1)).toMatchObject({ kind: "SYSTEM" });
    await request(app).post(api(`/support/conversations/${id}/rating`)).set(as("customer")).send({ rating: 5, comment: "Quick" }).expect(204);
    await request(app).post(api(`/support/conversations/${id}/close`)).set(as("customer")).expect(200);
    expect((await request(app).post(api(`/support/conversations/${id}/messages`)).set(as("customer")).send({ body: "one more", clientId: randomUUID() }).expect(409)).body.error.code).toBe("CONVERSATION_CLOSED");
    expect((await request(app).post(api(`/support/conversations/${id}/reopen`)).set(as("customer")).expect(200)).body.conversation.status).toBe("WAITING_SUPPORT");
    const events = (await prisma.supportEvent.findMany({ where: { ticketId: id } })).map((e) => e.type);
    expect(events).toEqual(expect.arrayContaining(["CREATED", "ASSIGNED", "TRANSFERRED", "PRIORITY", "STATUS", "RATED", "CLOSED", "REOPENED"]));
  });

  it("counts the statistics from the records", async () => {
    const s = (await request(app).get(api("/admin/support/overview")).set(as("agent")).expect(200)).body.stats;
    expect(s.total).toBe(await prisma.supportTicket.count());
    expect(s.satisfaction).not.toBeNull();
    expect(s.avgFirstResponseSec).toBeGreaterThanOrEqual(0);
    const ctx = (await request(app).get(api(`/admin/support/conversations/${id}/context`)).set(as("agent")).expect(200)).body;
    expect(ctx.account).toMatchObject({ id: ids["customer"], email: emails[0] });
  });

  it("gives support agents no way to touch money", async () => {
    await request(app).post(api(`/admin/users/${ids["customer"]}/wallet/adjustments`)).set(as("agent")).send({ direction: "CREDIT", bucket: "CASH", amount: "50", reason: "goodwill", key: randomUUID() }).expect(403);
    await request(app).patch(api(`/admin/orders/${randomUUID()}/payment`)).set(as("agent")).send({ status: "PAID", reference: "x" }).expect(403);
    await request(app).post(api(`/admin/orders/${randomUUID()}/refunds`)).set(as("agent")).send({ amount: "1.00", reference: "x" }).expect(403);
  });
});

describe("attachments", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const upload = (id: string, data: Buffer, who: "customer" | "other" = "customer", name = "photo.png") =>
    request(app).post(api(`/support/conversations/${id}/attachments?name=${name}&clientId=${randomUUID()}`)).set(as(who)).set("content-type", "application/octet-stream").send(data);

  it("takes photos and PDFs by their real type, serves them only to the conversation, and refuses the rest", async () => {
    const id = (await start("customer").expect(201)).body.conversation.id;
    const m = (await upload(id, png).expect(201)).body;
    expect(m.attachment).toMatchObject({ name: "photo.png", contentType: "image/png", size: png.length });
    const file = await request(app).get(api(`/support/conversations/${id}/attachments/${m.attachment.id}`)).set(as("customer")).expect(200);
    expect(file.headers["content-type"]).toBe("image/png");
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.headers["cache-control"]).toContain("no-store");
    await request(app).get(api(`/support/conversations/${id}/attachments/${m.attachment.id}`)).set(as("other")).expect(404);
    await request(app).get(api(`/admin/support/conversations/${id}/attachments/${m.attachment.id}`)).set(as("agent")).expect(200);
    expect((await upload(id, Buffer.from("MZ\x90\x00 an exe")).expect(415)).body.error.code).toBe("FILE_TYPE");
    expect((await upload(id, Buffer.from("<script>alert(1)</script>"), "customer", "x.png").expect(415)).body.error.code).toBe("FILE_TYPE");
    await upload(id, Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])).expect((r) => expect([413, 400]).toContain(r.status));
    await upload(id, png, "other").expect(404);
    expect((await upload(id, Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(32)]), "customer", "../../etc/passwd").expect(201)).body.attachment.name).toBe("passwd.pdf");
  });
});

describe("guests", () => {
  it("can write without an account, come back by cookie or by reference and code, and nobody else can", async () => {
    const email = `guest-${stamp}@lazaada.test`;
    await request(app).post(api("/support/conversations")).send({ subject: "Question", body: "Do you ship to Austin?", clientId: randomUUID() }).expect(400);
    await request(app).post(api("/support/conversations")).send({ subject: "Question", body: "Hi", clientId: randomUUID(), guest: { name: "Sam", email }, website: "spam" }).expect(400);
    const res = await request(app).post(api("/support/conversations")).send({ subject: "Question", body: "Do you ship to Austin?", clientId: randomUUID(), guest: { name: "Sam", email } }).expect(201);
    const t = res.body;
    expect(t.recoveryCode).toMatch(/^[A-Z2-9]{8}$/);
    const cookie = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("lz_support="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    const jar = cookie.split(";")[0]!;
    await request(app).get(api(`/support/conversations/${t.conversation.id}`)).set("Cookie", jar).expect(200);
    await request(app).get(api(`/support/conversations/${t.conversation.id}`)).expect(404);
    await request(app).get(api(`/support/conversations/${t.conversation.id}`)).set("Cookie", jar.replace(/\.[^.]+$/, ".forged")).expect(404);
    await thread(t.conversation.id, "other").expect(404);
    await request(app).post(api("/support/recover")).send({ reference: t.conversation.reference, code: "AAAAAAAA" }).expect(404);
    const back = await request(app).post(api("/support/recover")).send({ reference: t.conversation.reference, code: t.recoveryCode }).expect(200);
    const jar2 = (back.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("lz_support="))!.split(";")[0]!;
    const seen = (await request(app).get(api(`/support/conversations/${t.conversation.id}`)).set("Cookie", jar2).expect(200)).body;
    expect(seen.messages[0].body).toBe("Do you ship to Austin?");
    expect(seen.recoveryCode).toBeUndefined();
  });
});

describe("browser push (SIMULATED push service)", () => {
  // web-push only speaks https; the real library still builds and encrypts each request, and the stand-in answers it
  beforeAll(() => {
    vi.spyOn(webpush, "sendNotification").mockImplementation(async (sub, payload, options) => {
      const d = webpush.generateRequestDetails(sub, payload as string, options);
      received.push({ path: new URL(d.endpoint).pathname, body: (d.body as Buffer | null)?.toString("latin1") ?? "", headers: d.headers });
      if (pushAnswer >= 300) throw Object.assign(new Error("push refused"), { statusCode: pushAnswer });
      return { statusCode: pushAnswer, body: "", headers: {} };
    });
  });
  it("sends an encrypted alert to each of the person's browsers, records it, and forgets a withdrawn one", async () => {
    const keys = webpush.generateVAPIDKeys();
    Object.assign(env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@lazaada.test" });
    // keys alone are not enough: until staff switch push on, it is reported as unavailable
    expect((await request(app).get(api("/notifications/push")).set(as("customer")).expect(200)).body).toMatchObject({ configured: false, publicKey: null });
    await switchOn("PUSH");
    expect((await request(app).get(api("/notifications/push")).set(as("customer")).expect(200)).body).toMatchObject({ configured: true, publicKey: keys.publicKey });
    await request(app).post(api("/notifications/push-subscriptions")).set(as("customer")).send({ endpoint: "http://insecure.example/x", keys: { p256dh: "x".repeat(40), auth: "y".repeat(12) } }).expect(400);
    // a real browser's subscription keys, made here because no browser runs in this test
    const ecdh = (await import("node:crypto")).createECDH("prime256v1");
    ecdh.generateKeys();
    const sub = { p256dh: ecdh.getPublicKey("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") };
    await prisma.pushSubscription.create({ data: { userId: ids["customer"], endpoint: `http://localhost:${fakePort}/push/${stamp}-a`, ...sub } });
    await prisma.pushSubscription.create({ data: { userId: ids["customer"], endpoint: `http://localhost:${fakePort}/push/${stamp}-b`, ...sub } });
    const id = (await start("customer").expect(201)).body.conversation.id;
    await reply(id, "Your parcel is on its way.").expect(201);
    const pushed = received.filter((r) => r.path.startsWith("/push/"));
    expect(pushed).toHaveLength(2);
    expect(pushed[0]!.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(pushed[0]!.body).not.toContain("Your parcel");
    const d = await prisma.notificationDelivery.findFirstOrThrow({ where: { channel: "PUSH", notification: { userId: ids["customer"], ticketId: id } } });
    expect(d.status).toBe("SENT");

    pushAnswer = 410;
    await reply(id, "Second update.").expect(201);
    expect(await prisma.pushSubscription.count({ where: { userId: ids["customer"] } })).toBe(0);
    const gone = await prisma.notificationDelivery.findFirstOrThrow({ where: { channel: "PUSH", notification: { userId: ids["customer"], ticketId: id, body: "Second update." } } });
    expect(gone).toMatchObject({ status: "FAILED" });

    await reply(id, "Third update.").expect(201);
    expect(await prisma.notificationDelivery.count({ where: { notification: { userId: ids["customer"], body: "Third update." } } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: ids["customer"], body: "Third update." } })).toBe(1);
  });

  it("retries a push service that is down, then gives up and says so", async () => {
    const keys = webpush.generateVAPIDKeys();
    Object.assign(env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@lazaada.test" });
    await switchOn("PUSH");
    const ecdh = (await import("node:crypto")).createECDH("prime256v1");
    ecdh.generateKeys();
    await prisma.pushSubscription.create({ data: { userId: ids["other"], endpoint: `http://localhost:${fakePort}/push/${stamp}-c`, p256dh: ecdh.getPublicKey("base64url"), auth: Buffer.alloc(16, 3).toString("base64url") } });
    pushAnswer = 503;
    const id = (await start("other").expect(201)).body.conversation.id;
    await reply(id, "Hello").expect(201);
    const d = await prisma.notificationDelivery.findFirstOrThrow({ where: { notification: { userId: ids["other"], ticketId: id } } });
    expect(d).toMatchObject({ status: "RETRYING", attempts: 1 });
    expect(d.lastError).toContain("503");
    // the first wait of the default schedule (1, 5, 15, 30, 60 minutes)
    expect(d.nextAttemptAt.getTime() - d.updatedAt.getTime()).toBeGreaterThan(55_000);
    expect(d.nextAttemptAt.getTime() - d.updatedAt.getTime()).toBeLessThan(65_000);
    expect(await prisma.pushSubscription.count({ where: { userId: ids["other"] } })).toBe(1);
  });
});

describe("WhatsApp Cloud API (SIMULATED Graph API)", () => {
  const SECRET = "app-secret-for-tests";
  const configure = () => Object.assign(env, {
    WHATSAPP_ACCESS_TOKEN: "test-token", WHATSAPP_PHONE_NUMBER_ID: "1234567890", WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: "verify-me",
    WHATSAPP_API_BASE_URL: `http://localhost:${fakePort}`,
  });
  const waId = `1555${stamp.slice(0, 3)}${stamp.slice(3)}`.slice(0, 11);
  const hook = (payload: object, secret = SECRET) => {
    const raw = JSON.stringify(payload);
    return request(app).post(api("/support/webhooks/whatsapp")).set("content-type", "application/json")
      .set("x-hub-signature-256", `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`).send(raw);
  };
  const inbound = (id: string, body: string) => ({ entry: [{ changes: [{ value: { contacts: [{ wa_id: waId, profile: { name: "Kofi" } }], messages: [{ from: waId, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }] } }] }] });
  const statusOf = (id: string, status: string) => ({ entry: [{ changes: [{ value: { statuses: [{ id, status, ...(status === "failed" ? { errors: [{ title: "Re-engagement message" }] } : {}) }] } }] }] });

  it("is off without its settings, and verifies the webhook with the token", async () => {
    await hook(inbound(`wamid.${stamp}.0`, "hi")).expect(503);
    configure();
    await request(app).get(api("/support/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123")).expect(403);
    expect((await request(app).get(api("/support/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=123")).expect(200)).text).toBe("123");
  });

  it("brings messages into the inbox once, sends replies, follows statuses forward only, and respects opt-out and the 24-hour window", async () => {
    configure();
    await switchOn("WHATSAPP");
    await hook(inbound(`wamid.${stamp}.1`, "Hello from WhatsApp"), "wrong-secret").expect(401);
    expect(await prisma.supportTicket.count({ where: { waId } })).toBe(0);
    expect((await hook(inbound(`wamid.${stamp}.1`, "Hello from WhatsApp")).expect(200)).body).toMatchObject({ messages: 1 });
    expect((await hook(inbound(`wamid.${stamp}.1`, "Hello from WhatsApp")).expect(200)).body).toMatchObject({ messages: 0, duplicates: 1 });
    const t = await prisma.supportTicket.findFirstOrThrow({ where: { waId } });
    expect(t).toMatchObject({ channel: "WHATSAPP", userId: null, guestName: "Kofi" });
    // receiving works whether or not sending is switched on; sending needs the switch
    await prisma.communicationChannelState.update({ where: { channel: "WHATSAPP" }, data: { enabled: false } });
    expect((await reply(t.id, "Not yet").expect(409)).body.error.code).toBe("WHATSAPP_NOT_CONFIGURED");
    await switchOn("WHATSAPP");
    const inboxRow = (await request(app).get(api("/admin/support/conversations?channel=WHATSAPP")).set(as("agent")).expect(200)).body.items.find((c: { id: string }) => c.id === t.id);
    expect(inboxRow.customer.phone).toBe(`+${waId}`);

    const r = (await reply(t.id, "Hi Kofi, how can we help?").expect(201)).body;
    const sent = received.find((x) => x.path === "/v21.0/1234567890/messages")!;
    expect(JSON.parse(sent.body)).toMatchObject({ messaging_product: "whatsapp", to: waId, type: "text", text: { body: "Hi Kofi, how can we help?" } });
    expect(sent.headers["authorization"]).toBe("Bearer test-token");
    const row = await prisma.supportMessage.findUniqueOrThrow({ where: { id: r.id } });
    expect(row.externalStatus).toBe("sent");
    expect(await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { supportMessageId: r.id } })).toMatchObject({ status: "sent", attempts: 1, waMessageId: row.externalId });
    await hook(statusOf(row.externalId!, "read")).expect(200);
    await hook(statusOf(row.externalId!, "delivered")).expect(200);
    expect((await prisma.supportMessage.findUniqueOrThrow({ where: { id: r.id } })).externalStatus).toBe("read");
    expect((await staffThread(t.id).expect(200)).body.messages.find((m: { id: string }) => m.id === r.id).state).toBe("read");

    // a contact's number is not proof of identity: linking needs the account's own number to match
    await request(app).post(api(`/admin/support/conversations/${t.id}/link`)).set(as("agent")).send({ userId: ids["customer"] }).expect(409);

    await hook(inbound(`wamid.${stamp}.2`, "STOP")).expect(200);
    expect((await reply(t.id, "Are you there?").expect(409)).body.error.code).toBe("WHATSAPP_OPTED_OUT");
    await hook(inbound(`wamid.${stamp}.3`, "START")).expect(200);
    await prisma.supportTicket.update({ where: { id: t.id }, data: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect((await reply(t.id, "Late reply").expect(409)).body.error.code).toBe("WHATSAPP_WINDOW_CLOSED");
    env["WHATSAPP_TEMPLATE_NAME"] = "support_follow_up";
    received.length = 0;
    const late = (await reply(t.id, "Late reply").expect(201)).body;
    expect(JSON.parse(received[0]!.body)).toMatchObject({ type: "template", template: { name: "support_follow_up" } });
    expect(late.error ?? (await prisma.supportMessage.findUniqueOrThrow({ where: { id: late.id } })).externalError).toContain("template");
  });

  it("retries a reply only when Meta could not be reached or said 'later', and leaves a refused one for a person", async () => {
    configure();
    await switchOn("WHATSAPP");
    env["WHATSAPP_API_BASE_URL"] = "http://localhost:1"; // nothing listens there: nothing was sent, so trying again is safe
    const t = await prisma.supportTicket.findFirstOrThrow({ where: { waId } });
    await prisma.supportTicket.update({ where: { id: t.id }, data: { lastInboundAt: new Date() } });
    const r = (await reply(t.id, "Will this arrive?").expect(201)).body;
    const queued = await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { supportMessageId: r.id } });
    expect(queued).toMatchObject({ status: "retrying", attempts: 1, lastError: "WhatsApp could not be reached" });
    expect(queued.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    // not due yet: the queue leaves it alone
    configure();
    await processWhatsAppQueue();
    expect((await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe("retrying");
    await prisma.whatsAppOutbound.update({ where: { id: queued.id }, data: { nextAttemptAt: new Date() } });
    await processWhatsAppQueue();
    expect(await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id: queued.id } })).toMatchObject({ status: "sent", attempts: 2 });
    expect((await prisma.supportMessage.findUniqueOrThrow({ where: { id: r.id } })).externalStatus).toBe("sent");
    expect(received.filter((x) => x.path.endsWith("/messages"))).toHaveLength(1);

    // Meta rate limit with Retry-After: waits at least that long
    graphAnswer = { status: 429, body: { error: { message: "Too many messages", code: 130429 } } };
    const slow = (await reply(t.id, "Busy?").expect(201)).body;
    const slowRow = await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { supportMessageId: slow.id } });
    expect(slowRow.status).toBe("retrying");

    // a refusal (bad number, policy) is final: no automatic retry, a person decides
    graphAnswer = { status: 400, body: { error: { message: "Recipient phone number not in allowed list", code: 131030 } } };
    const bad = (await reply(t.id, "Refused?").expect(201)).body;
    expect(bad).toMatchObject({ state: "failed" });
    const badRow = await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { supportMessageId: bad.id } });
    expect(badRow).toMatchObject({ status: "failed", attempts: 1 });
    expect(badRow.lastError).toContain("not in allowed list");
    graphAnswer = null;
    const again = (await request(app).post(api(`/admin/support/conversations/${t.id}/messages/${bad.id}/retry`)).set(as("agent")).expect(200)).body;
    expect(again.externalStatus).toBe("sent");
    const m = await prisma.supportMessage.findUniqueOrThrow({ where: { id: bad.id } });
    await hook(statusOf(m.externalId!, "failed")).expect(200);
    expect((await prisma.supportMessage.findUniqueOrThrow({ where: { id: bad.id } })).externalError).toBe("Re-engagement message");
    expect((await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id: badRow.id } })).status).toBe("failed");

    // a send cut off half-way may have reached the customer: it is never repeated by itself
    await prisma.whatsAppOutbound.update({ where: { id: slowRow.id }, data: { status: "processing" } });
    await prisma.$executeRaw`UPDATE whatsapp_outbound SET updated_at = now() - interval '10 minutes' WHERE id = ${slowRow.id}`;
    received.length = 0;
    expect((await processWhatsAppQueue()).unconfirmed).toBe(1);
    expect((await prisma.whatsAppOutbound.findUniqueOrThrow({ where: { id: slowRow.id } })).status).toBe("failed");
    expect(received).toHaveLength(0);
  });
});

describe("calling support from the website (SIMULATED Twilio)", () => {
  const configure = () => Object.assign(env, {
    TWILIO_ACCOUNT_SID: "AC_test", TWILIO_API_KEY_SID: "SK_test", TWILIO_API_KEY_SECRET: "key-secret", TWILIO_TWIML_APP_SID: "AP_test",
    TWILIO_AUTH_TOKEN: "auth-token", TWILIO_CALLER_ID: "+15550001111", APP_ORIGIN: "https://shop.example.test",
  });

  it("is unavailable until set up and switched on, and the microphone stays blocked", async () => {
    expect((await request(app).post(api("/support/voice/token")).set(as("customer")).expect(409)).body.error.code).toBe("VOICE_NOT_CONFIGURED");

    expect((await request(app).get(api("/support/config")).expect(200)).headers["permissions-policy"]).toContain("microphone=()");
    configure();
    expect((await request(app).post(api("/support/voice/token")).set(as("customer")).expect(409)).body.error.code).toBe("VOICE_NOT_CONFIGURED");
    expect((await request(app).get(api("/support/config")).expect(200)).body.voice).toBe(false);
  });

  it("gives a signed-in person a token that can only call through our app, and rings only the support number", async () => {
    configure();
    await switchOn("VOICE");
    await request(app).post(api("/support/voice/token")).expect(401);
    const { token, identity } = (await request(app).post(api("/support/voice/token")).set(as("customer")).expect(200)).body;
    const [header, payload] = token.split(".").slice(0, 2).map((p: string) => JSON.parse(Buffer.from(p, "base64url").toString()));
    expect(header).toMatchObject({ alg: "HS256", cty: "twilio-fpa;v=1" });
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(600);
    expect(payload).toMatchObject({ iss: "SK_test", sub: "AC_test", grants: { identity, voice: { outgoing: { application_sid: "AP_test" }, incoming: { allow: false } } } });
    expect((await request(app).get(api("/support/config")).expect(200)).headers["permissions-policy"]).toContain("microphone=(self)");

    const params = { CallSid: `CA${stamp}`, From: `client:${identity}`, To: "+19999999999" };
    const url = "https://shop.example.test/api/v1/support/voice/twiml";
    await request(app).post(api("/support/voice/twiml")).type("form").set("x-twilio-signature", "forged").send(params).expect(401);
    const twiml = (await request(app).post(api("/support/voice/twiml")).type("form").set("x-twilio-signature", twilioSignature("auth-token", url, params)).send(params).expect(200)).text;
    expect(twiml).toContain("<Number");
    expect(twiml).toContain("+15715041126</Number>");
    expect(twiml).not.toContain("+19999999999");
    expect(twiml).toContain('timeLimit="1800"');
    expect(twiml).toContain('answerOnBridge="true"');
    expect(twiml).not.toMatch(/record/i);
    const status = { CallSid: `CA${stamp}`, CallStatus: "completed", CallDuration: "42" };
    await request(app).post(api("/support/voice/status")).type("form").set("x-twilio-signature", twilioSignature("auth-token", "https://shop.example.test/api/v1/support/voice/status", status)).send(status).expect(200);
    expect(await prisma.supportCall.findUniqueOrThrow({ where: { callSid: `CA${stamp}` } })).toMatchObject({ status: "completed", durationSec: 42, userId: ids["customer"] });
    await prisma.supportCall.deleteMany({ where: { callSid: `CA${stamp}` } });
  });
});

describe("settings and escalation", () => {
  it("lets agents change hours and messages, refuses nonsense, and raises a conversation left waiting", async () => {
    const s = (await request(app).get(api("/admin/support/settings")).set(as("agent")).expect(200)).body;
    await request(app).put(api("/admin/support/settings")).set(as("agent")).send({ ...s, timeZone: "Mars/Olympus" }).expect(400);
    await request(app).put(api("/admin/support/settings")).set(as("agent")).send({ ...s, hours: s.hours.slice(0, 3) }).expect(400);
    await request(app).put(api("/admin/support/settings")).set(as("agent")).send({ ...s, escalateAfterMinutes: 5 }).expect(200);
    const id = (await start("other").expect(201)).body.conversation.id;
    await prisma.supportTicket.update({ where: { id }, data: { lastActivityAt: new Date(Date.now() - 10 * 60_000) } });
    expect(await escalate()).toBeGreaterThan(0);
    expect(await prisma.supportTicket.findUniqueOrThrow({ where: { id } })).toMatchObject({ priority: "HIGH" });
    await escalate();
    expect(await prisma.supportEvent.count({ where: { ticketId: id, type: "ESCALATED" } })).toBe(1);
    await request(app).put(api("/admin/support/settings")).set(as("agent")).send(s).expect(200);
    const r = (await request(app).post(api("/admin/support/replies")).set(as("agent")).send({ title: `Hello ${stamp}`, body: "Thanks for writing." }).expect(201)).body;
    await request(app).delete(api(`/admin/support/replies/${r.id}`)).set(as("agent")).expect(204);
  });
});
