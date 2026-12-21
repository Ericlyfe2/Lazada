import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import request from "supertest";
import webpush from "web-push";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/createApp.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { notify, processDeliveries } from "../src/modules/notifications/service.js";
import { signUp } from "./signUp.js";

/**
 * Admin Communications: provider checks, the on/off rule, the retry queue and the scheduled run.
 * Meta's Graph API, Twilio and push services are local stand-ins (SIMULATED); no real provider is contacted.
 */
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const api = (path: string) => `/api/v1${path}`;
const names = ["boss", "agent", "orders", "member"] as const;
const tok: Record<string, string> = {};
const ids = {} as Record<(typeof names)[number], string>;
const as = (who: (typeof names)[number]) => ({ Authorization: `Bearer ${tok[who]}` });
const env = process.env as Record<string, string | undefined>;
const saved = { ...env };

let fake: Server;
let base = "";
const hits: { method: string; path: string; auth: string | undefined; body: string }[] = [];
let twilioVoiceUrl = "";

beforeAll(async () => {
  for (const n of names) tok[n] = await signUp(`comm-${n}-${stamp}@lazaada.test`);
  for (const n of names) ids[n] = (await request(app).get(api("/me")).set(as(n)).expect(200)).body.id;
  await prisma.user.update({ where: { id: ids["boss"] }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { id: ids["agent"] }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
  await prisma.user.update({ where: { id: ids["orders"] }, data: { isAdmin: true, adminRole: "ORDER_MANAGER" } });
  fake = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      const path = req.url ?? "";
      hits.push({ method: req.method ?? "", path, auth: req.headers.authorization, body });
      const json = (status: number, b: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(b));
      // Meta Graph API
      if (path.startsWith("/v21.0/1234567890?")) return json(req.headers.authorization === "Bearer good-token" ? 200 : 401, req.headers.authorization === "Bearer good-token" ? { display_phone_number: "+1 571-504-1126", verified_name: "Lazaada", quality_rating: "GREEN" } : { error: { message: "Invalid OAuth access token" } });
      if (path.startsWith("/v21.0/999000?")) return json(200, { name: "Lazaada WABA" });
      if (path === "/v21.0/1234567890/messages") return json(200, { messages: [{ id: `wamid.${randomUUID()}` }] });
      // Twilio REST API
      if (path === "/2010-04-01/Accounts/AC_test.json") return json(req.headers.authorization === `Basic ${Buffer.from("SK_test:key-secret").toString("base64")}` ? 200 : 401, { friendly_name: "Lazaada", status: "active" });
      if (path === "/2010-04-01/Accounts/AC_test/Applications/AP_test.json") return json(200, { friendly_name: "Support calls", voice_url: twilioVoiceUrl });
      json(404, {});
    });
  });
  await new Promise<void>((r) => fake.listen(0, r));
  base = `http://localhost:${(fake.address() as { port: number }).port}`;
});

afterEach(async () => {
  for (const k of Object.keys(env)) if (!(k in saved)) delete env[k];
  Object.assign(env, saved);
  hits.length = 0;
  vi.restoreAllMocks();
  await prisma.communicationChannelState.deleteMany({});
});

afterAll(async () => {
  const people = Object.values(ids);
  await prisma.whatsAppOutbound.deleteMany({ where: { createdBy: { in: people } } });
  await prisma.communicationRun.deleteMany({});
  await prisma.user.deleteMany({ where: { id: { in: people } } });
  await new Promise((r) => fake.close(r));
  await prisma.$disconnect();
  redis.disconnect();
});

const channels = (who: (typeof names)[number]) => request(app).get(api("/admin/communications/channels")).set(as(who));
const channel = async (ch: string) => (await channels("boss").expect(200)).body.items.find((c: { channel: string }) => c.channel === ch);
const verify = (ch: string, who: (typeof names)[number] = "boss") => request(app).post(api(`/admin/communications/channels/${ch}/verify`)).set(as(who));
const toggle = (ch: string, enabled: boolean, who: (typeof names)[number] = "boss") => request(app).put(api(`/admin/communications/channels/${ch}`)).set(as(who)).send({ enabled });
const pushKeys = () => {
  const k = webpush.generateVAPIDKeys();
  Object.assign(env, { VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: "https://lazaada.test" });
  return k;
};

describe("who may see and change channels", () => {
  it("shows the four channels to support staff, lets only settings managers change them, and never sends a secret", async () => {
    await channels("member").expect(403);
    await channels("orders").expect(403);
    const body = (await channels("agent").expect(200)).body;
    expect(body.items.map((c: { channel: string }) => c.channel)).toEqual(["WHATSAPP", "VOICE", "PUSH", "RETRIES"]);
    await verify("PUSH", "agent").expect(403);
    await toggle("PUSH", true, "agent").expect(403);
    const k = pushKeys();
    const text = JSON.stringify((await channels("boss").expect(200)).body);
    expect(text).not.toContain(k.privateKey);
  });
});

describe("switching on needs a passing provider check", () => {
  it("refuses a channel without settings, then without a check, and switches it on after one", async () => {
    const none = await channel("PUSH");
    expect(none).toMatchObject({ configured: false, enabled: false, missing: ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] });
    expect((await toggle("PUSH", true).expect(409)).body.error.code).toBe("CHANNEL_NOT_CONFIGURED");
    pushKeys();
    expect((await toggle("PUSH", true).expect(409)).body.error.code).toBe("CHANNEL_NOT_VERIFIED");
    expect((await verify("PUSH").expect(200)).body).toMatchObject({ ok: true, channel: { canEnable: true, enabled: false } });
    expect((await toggle("PUSH", true).expect(200)).body).toMatchObject({ enabled: true });
    // a check made long ago does not count
    await toggle("PUSH", false).expect(200);
    await prisma.communicationChannelState.update({ where: { channel: "PUSH" }, data: { verifiedAt: new Date(Date.now() - 20 * 60_000) } });
    expect((await toggle("PUSH", true).expect(409)).body.error.code).toBe("CHANNEL_NOT_VERIFIED");
  });

  it("fails a push key pair that does not belong together, and a failed check switches the channel off", async () => {
    pushKeys();
    await verify("PUSH").expect(200);
    await toggle("PUSH", true).expect(200);
    env["VAPID_PUBLIC_KEY"] = webpush.generateVAPIDKeys().publicKey;
    const r = (await verify("PUSH").expect(200)).body;
    expect(r).toMatchObject({ ok: false, channel: { enabled: false, canEnable: false } });
    expect(r.error).toContain("does not belong");
  });

  it("checks WhatsApp against Meta: a bad token fails, a good one shows the number and the business account", async () => {
    Object.assign(env, { WHATSAPP_ACCESS_TOKEN: "bad-token", WHATSAPP_PHONE_NUMBER_ID: "1234567890", WHATSAPP_APP_SECRET: "s", WHATSAPP_VERIFY_TOKEN: "v", WHATSAPP_BUSINESS_ACCOUNT_ID: "999000", WHATSAPP_API_BASE_URL: base });
    const bad = (await verify("WHATSAPP").expect(200)).body;
    expect(bad).toMatchObject({ ok: false });
    expect(bad.error).toContain("Invalid OAuth access token");
    env["WHATSAPP_ACCESS_TOKEN"] = "good-token";
    const good = (await verify("WHATSAPP").expect(200)).body;
    expect(good.ok).toBe(true);
    expect(good.channel.details).toMatchObject({ phoneNumber: "+1 571-504-1126", verifiedName: "Lazaada", matchesSupportNumber: true, businessAccountId: "999000", businessAccountName: "Lazaada WABA" });
    expect(JSON.stringify(good)).not.toContain("good-token");
    await toggle("WHATSAPP", true).expect(200);

    // a test goes out as the approved template, through the queue, and is recorded
    await request(app).post(api("/admin/communications/whatsapp/test")).set(as("boss")).send({ to: "not a number" }).expect(400);
    const t = (await request(app).post(api("/admin/communications/whatsapp/test")).set(as("boss")).send({ to: "+233 20 000 0000".replace(/\s/g, "") }).expect(200)).body;
    expect(t.status).toBe("sent");
    const sent = hits.find((h) => h.path === "/v21.0/1234567890/messages")!;
    expect(JSON.parse(sent.body)).toMatchObject({ to: "233200000000", type: "template", template: { name: "hello_world" } });
    const job = (await request(app).get(api("/admin/communications/jobs?source=WHATSAPP")).set(as("agent")).expect(200)).body.items.find((j: { id: string }) => j.id === t.id);
    expect(job).toMatchObject({ status: "sent", to: "…0000", canRetry: false });
  });

  it("checks Twilio with the API key and insists the TwiML app points at this site", async () => {
    Object.assign(env, {
      TWILIO_ACCOUNT_SID: "AC_test", TWILIO_API_KEY_SID: "SK_test", TWILIO_API_KEY_SECRET: "key-secret", TWILIO_TWIML_APP_SID: "AP_test",
      TWILIO_AUTH_TOKEN: "auth-token", TWILIO_CALLER_ID: "+15550001111", APP_ORIGIN: "https://shop.example.test", TWILIO_API_BASE_URL: base,
    });
    twilioVoiceUrl = "https://elsewhere.example/twiml";
    const wrong = (await verify("VOICE").expect(200)).body;
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toContain("https://shop.example.test/api/v1/support/voice/twiml");
    twilioVoiceUrl = "https://shop.example.test/api/v1/support/voice/twiml";
    const right = (await verify("VOICE").expect(200)).body;
    expect(right).toMatchObject({ ok: true, channel: { details: { accountStatus: "active", dials: "+15715041126" } } });
    expect(JSON.stringify(right)).not.toContain("key-secret");
  });
});

describe("the retry queue", () => {
  const subscribe = async (who: (typeof names)[number]) => {
    const ecdh = (await import("node:crypto")).createECDH("prime256v1");
    ecdh.generateKeys();
    await prisma.pushSubscription.create({ data: { userId: ids[who], endpoint: `https://push.example.test/${stamp}-${randomUUID()}`, p256dh: ecdh.getPublicKey("base64url"), auth: Buffer.alloc(16, 5).toString("base64url") } });
  };
  const pushOn = async () => {
    pushKeys();
    await prisma.communicationChannelState.upsert({ where: { channel: "PUSH" }, create: { channel: "PUSH", enabled: true }, update: { enabled: true } });
  };
  const pushAnswers = (answer: () => { status: number; retryAfter?: string }) =>
    vi.spyOn(webpush, "sendNotification").mockImplementation(async () => {
      const a = answer();
      if (a.status >= 300) throw Object.assign(new Error("refused"), { statusCode: a.status, headers: a.retryAfter ? { "retry-after": a.retryAfter } : {} });
      return { statusCode: a.status, body: "", headers: {} };
    });
  const due = (id: string) => prisma.notificationDelivery.update({ where: { id }, data: { nextAttemptAt: new Date() } });

  it("waits 1, 5, 15, 30 and 60 minutes between tries, then marks the try failed", async () => {
    await pushOn();
    await subscribe("member");
    pushAnswers(() => ({ status: 503 }));
    const [id] = await notify([ids["member"]], { kind: "TEST", title: "Hello", body: "x", sender: "Lazaada", link: "/" });
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const d = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: id! } });
      if (d.status !== "RETRYING") break;
      waits.push(Math.round((d.nextAttemptAt.getTime() - d.updatedAt.getTime()) / 60_000));
      await due(id!);
      await processDeliveries({ ids: [id!] });
    }
    expect(waits).toEqual([1, 5, 15, 30, 60]);
    expect(await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: id! } })).toMatchObject({ status: "FAILED", attempts: 6 });
  });

  it("follows the schedule set in support settings, and a provider's Retry-After when longer", async () => {
    await request(app).put(api("/admin/support/settings")).set(as("boss")).send({ ...(await request(app).get(api("/admin/support/settings")).set(as("boss"))).body, retryMinutes: [2] }).expect(200);
    try {
      await pushOn();
      await subscribe("member");
      pushAnswers(() => ({ status: 429, retryAfter: "600" }));
      const [id] = await notify([ids["member"]], { kind: "TEST", title: "Hello", body: "y", sender: "Lazaada", link: "/" });
      const d = await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: id! } });
      expect(Math.round((d.nextAttemptAt.getTime() - d.updatedAt.getTime()) / 60_000)).toBe(10);
      await due(id!);
      await processDeliveries({ ids: [id!] });
      expect((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: id! } })).status).toBe("FAILED");
    } finally {
      const cur = (await request(app).get(api("/admin/support/settings")).set(as("boss"))).body;
      await request(app).put(api("/admin/support/settings")).set(as("boss")).send({ ...cur, retryMinutes: [1, 5, 15, 30, 60] }).expect(200);
    }
  });

  it("lets staff cancel a waiting try and send a failed one again; a stuck one is marked, not resent", async () => {
    await pushOn();
    await subscribe("member");
    let status = 503;
    const spy = pushAnswers(() => ({ status }));
    const [id] = await notify([ids["member"]], { kind: "TEST", title: "Hello", body: "z", sender: "Lazaada", link: "/" });
    const cancel = (who: (typeof names)[number]) => request(app).post(api(`/admin/communications/jobs/${id}/cancel`)).set(as(who)).send({ source: "NOTIFICATION" });
    await cancel("agent").expect(403);
    await cancel("boss").expect(200);
    await cancel("boss").expect(409);
    await due(id!);
    await processDeliveries();
    expect((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: id! } })).status).toBe("CANCELLED");

    await prisma.notificationDelivery.update({ where: { id: id! }, data: { status: "FAILED" } });
    status = 201;
    const again = (await request(app).post(api(`/admin/communications/jobs/${id}/retry`)).set(as("boss")).send({ source: "NOTIFICATION" }).expect(200)).body;
    expect(again.status).toBe("sent");

    await prisma.notificationDelivery.update({ where: { id: id! }, data: { status: "PROCESSING" } });
    await prisma.$executeRaw`UPDATE notification_deliveries SET updated_at = now() - interval '10 minutes' WHERE id = ${id}`;
    spy.mockClear();
    expect((await processDeliveries()).unconfirmed).toBeGreaterThanOrEqual(1);
    expect((await prisma.notificationDelivery.findUniqueOrThrow({ where: { id: id! } })).status).toBe("FAILED");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("the scheduled run", () => {
  const cron = (auth?: string) => {
    const r = request(app).get(api("/internal/communications"));
    return auth ? r.set("authorization", auth) : r;
  };

  it("needs the cron secret, does nothing while switched off, runs once at a time, and records every run", async () => {
    delete env["CRON_SECRET"];
    await cron("Bearer x").expect(503);
    env["CRON_SECRET"] = "cron-secret-for-tests";
    await cron().expect(401);
    await cron("Bearer wrong").expect(401);
    expect((await cron("Bearer cron-secret-for-tests").expect(200)).body).toMatchObject({ ok: true, skipped: "Scheduled retries are switched off" });

    await verify("RETRIES").expect(200);
    await toggle("RETRIES", true).expect(200);
    const run = (await cron("Bearer cron-secret-for-tests").expect(200)).body;
    expect(run.ok).toBe(true);
    expect(run.summary).toHaveProperty("notifications");
    expect(run.summary).toHaveProperty("whatsapp");

    // another run holds the lease: this one steps aside
    await prisma.communicationChannelState.update({ where: { channel: "RETRIES" }, data: { leaseUntil: new Date(Date.now() + 60_000) } });
    expect((await cron("Bearer cron-secret-for-tests").expect(200)).body.skipped).toBe("Another run is in progress");
    await prisma.communicationChannelState.update({ where: { channel: "RETRIES" }, data: { leaseUntil: null } });

    // a person can run it by hand even while it is switched off
    await toggle("RETRIES", false).expect(200);
    await request(app).post(api("/admin/communications/runs")).set(as("agent")).expect(403);
    expect((await request(app).post(api("/admin/communications/runs")).set(as("boss")).expect(200)).body.ok).toBe(true);

    const runs = (await request(app).get(api("/admin/communications/runs")).set(as("agent")).expect(200)).body.items;
    expect(runs.slice(0, 4).map((r: { trigger: string }) => r.trigger)).toEqual(["manual", "cron", "cron", "cron"]);
    expect((await channel("RETRIES")).lastSuccessAt).not.toBeNull();
  });
});
