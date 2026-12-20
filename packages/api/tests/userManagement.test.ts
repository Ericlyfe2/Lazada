import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { can } from "@lazaada/shared";
import { createApp } from "../src/createApp.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { signUp, usLocal, usPhone } from "./signUp.js";

/**
 * Admin user management: status, sessions, soft delete, password-reset links and the audit trail.
 * Test accounts only; every account made here is removed afterwards.
 */
const app = createApp();
const stamp = String(Date.now()).slice(-7);
const PASSWORD = "Passw0rd!23";
const api = (path: string) => `/api/v1${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  ((res.headers["set-cookie"] as string[] | undefined) ?? []).find((c) => c.startsWith("lz_session="))?.split(";")[0] ?? "";

const adminEmail = `um-admin-${stamp}@lazaada.test`;
const supportEmail = `um-support-${stamp}@lazaada.test`;
const providerEmail = `um-provider-${stamp}@lazaada.test`;
const phones = { a: usPhone(stamp, 1), b: usPhone(stamp, 2), noEmail: usPhone(stamp, 3) };
const local = usLocal; // +1AAAEEELLLL -> (AAA) EEE-LLLL

let admin: string;
let support: string;
let adminId: string;
const ids = { a: "", b: "", noEmail: "", provider: "" };

async function phoneUser(phone: string, firstName: string) {
  const res = await request(app).post(api("/auth/signup/phone")).send({ firstName, lastName: "Tester", phone: local(phone), password: PASSWORD }).expect(201);
  const row = await prisma.user.findUniqueOrThrow({ where: { phoneKey: phone }, select: { id: true } });
  return { id: row.id, cookie: cookieOf(res) };
}
const asAdmin = (verb: "get" | "post" | "patch" | "delete", path: string) => request(app)[verb](api(`/admin${path}`)).set(bearer(admin));

let sessions: { a: string; b: string };

beforeAll(async () => {
  [admin, support] = await Promise.all([signUp(adminEmail), signUp(supportEmail)]);
  const providerToken = await signUp(providerEmail);
  adminId = (await request(app).get(api("/me")).set(bearer(admin)).expect(200)).body.id;
  await request(app).get(api("/me")).set(bearer(support)).expect(200);
  ids.provider = (await request(app).get(api("/me")).set(bearer(providerToken)).expect(200)).body.id;
  await prisma.user.update({ where: { id: adminId }, data: { isAdmin: true, adminRole: "SUPER_ADMIN" } });
  await prisma.user.update({ where: { email: supportEmail }, data: { isAdmin: true, adminRole: "SUPPORT_AGENT" } });
  const a = await phoneUser(phones.a, "Aba");
  const b = await phoneUser(phones.b, "Kofi");
  const n = await phoneUser(phones.noEmail, "Yaw");
  ids.a = a.id; ids.b = b.id; ids.noEmail = n.id;
  sessions = { a: a.cookie, b: b.cookie };
  // a real address plus a saved phone number: the reset link may be emailed
  await prisma.user.update({ where: { id: ids.a }, data: { email: `um-a-${stamp}@lazaada.test` } });
});

afterAll(async () => {
  const userIds = [ids.a, ids.b, ids.noEmail, ids.provider, adminId].filter(Boolean);
  await prisma.adminAction.deleteMany({ where: { actorId: adminId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.user.deleteMany({ where: { email: supportEmail } });
  await prisma.$disconnect();
  redis.disconnect();
});

const mutableEnv = env as unknown as Record<string, string | undefined>;
const savedEnv = { APP_ORIGIN: mutableEnv["APP_ORIGIN"], RESEND_API_KEY: mutableEnv["RESEND_API_KEY"], EMAIL_FROM: mutableEnv["EMAIL_FROM"] };
afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(mutableEnv, savedEnv);
});

/** Replaces only the Resend call; everything else (Neon Auth, JWKS) goes through untouched. */
function captureEmail(outcome: "ok" | "fail" = "ok") {
  const sent: { to: string; html: string; subject: string }[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("https://api.resend.com/")) {
      sent.push(JSON.parse(String(init?.body)) as { to: string; html: string; subject: string });
      return new Response("{}", { status: outcome === "ok" ? 200 : 500 });
    }
    return real(input, init);
  });
  return sent;
}
const tokenIn = (html: string) => decodeURIComponent(/reset-password\?token=([^"&<\s]+)/.exec(html)![1]!);
const configureEmail = () => Object.assign(mutableEnv, { APP_ORIGIN: "https://shop.example.test", RESEND_API_KEY: "re_test_key", EMAIL_FROM: "Lazaada <no-reply@shop.example.test>" });

describe("who may manage users", () => {
  it("lets support staff look but not change", async () => {
    await request(app).get(api("/admin/users")).set(bearer(support)).expect(200);
    await request(app).get(api(`/admin/users/${ids.a}`)).set(bearer(support)).expect(200);
    await request(app).patch(api(`/admin/users/${ids.a}/status`)).set(bearer(support)).send({ status: "DISABLED" }).expect(403);
    await request(app).post(api(`/admin/users/${ids.a}/revoke-sessions`)).set(bearer(support)).expect(403);
    await request(app).post(api(`/admin/users/${ids.a}/password-reset`)).set(bearer(support)).send({}).expect(403);
    await request(app).delete(api(`/admin/users/${ids.a}`)).set(bearer(support)).send({ confirm: true }).expect(403);
  });

  it("keeps customers:manage to the super admin, by the permission table", () => {
    expect(can("SUPER_ADMIN", "customers:manage")).toBe(true);
    for (const role of ["SHOP_MANAGER", "ORDER_MANAGER", "SUPPORT_AGENT", "FINANCE_MANAGER", "MARKETING_MANAGER"] as const) {
      expect(can(role, "customers:manage")).toBe(false);
    }
  });

  it("turns away shoppers and signed-out callers", async () => {
    await request(app).get(api("/admin/users")).expect(401);
    await request(app).get(api("/admin/users")).set("Cookie", sessions.b).expect(403);
  });
});

describe("listing and detail", () => {
  it("lists with filters and never returns credentials or the stand-in email", async () => {
    const list = await asAdmin("get", `/users?q=${encodeURIComponent(phones.b)}`).expect(200);
    const row = list.body.items.find((u: { id: string }) => u.id === ids.b);
    expect(row).toMatchObject({ email: "", status: "ACTIVE", authProvider: "phone", phone: phones.b });
    const text = JSON.stringify(list.body);
    for (const secret of ["passwordHash", "scrypt$", "tokenHash", "phone.lazaada.invalid"]) expect(text).not.toContain(secret);
    const stats = await asAdmin("get", "/user-stats").expect(200);
    expect(stats.body.total).toBeGreaterThan(0);
    const suspended = await asAdmin("get", "/users?status=SUSPENDED").expect(200);
    expect(suspended.body.items.every((u: { status: string }) => u.status === "SUSPENDED")).toBe(true);
  });

  it("rejects an unknown filter and gives a 404 for an unknown user", async () => {
    await asAdmin("get", "/users?status=NOPE").expect(400);
    await asAdmin("get", "/users/does-not-exist").expect(404);
  });

  it("detail carries no secret values", async () => {
    const detail = await asAdmin("get", `/users/${ids.b}`).expect(200);
    expect(detail.body).toMatchObject({ hasPassword: true, hasPhoneAuth: true, hasFacebookAuth: false });
    const text = JSON.stringify(detail.body);
    for (const secret of ["passwordHash", "scrypt$", "tokenHash"]) expect(text).not.toContain(secret);
  });
});

describe("profile", () => {
  it("normalises the phone number and refuses one that belongs to someone else", async () => {
    const ok = await asAdmin("patch", `/users/${ids.b}/profile`).send({ firstName: "Kofi", phone: local(phones.b) }).expect(200);
    expect(ok.body.phone).toBe(phones.b);
    const taken = await asAdmin("patch", `/users/${ids.b}/profile`).send({ phone: phones.a }).expect(409);
    expect(taken.body.error.code).toBe("PHONE_TAKEN");
    await asAdmin("patch", `/users/${ids.b}/profile`).send({ phone: "12345" }).expect(400);
    await asAdmin("patch", `/users/${ids.b}/profile`).send({}).expect(400);
    await asAdmin("patch", `/users/${ids.b}/profile`).send({ isAdmin: true, firstName: "x" }).expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.b } })).isAdmin).toBe(false);
  });
});

describe("suspend, disable and revoke", () => {
  it("signs a suspended customer out at once and lets them back when reactivated", async () => {
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(200);
    const res = await asAdmin("patch", `/users/${ids.b}/status`).send({ status: "SUSPENDED", reason: "test" }).expect(200);
    expect(res.body).toMatchObject({ status: "SUSPENDED", statusReason: "test", statusUpdatedBy: adminId });
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(401);
    const login = await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.b), password: PASSWORD }).expect(401);
    expect(login.body.error.code).toBe("INVALID_LOGIN");
    await asAdmin("patch", `/users/${ids.b}/status`).send({ status: "ACTIVE" }).expect(200);
    // the old cookie stays dead (version moved on), a fresh sign-in works
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(401);
    const again = await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.b), password: PASSWORD }).expect(200);
    sessions.b = cookieOf(again);
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(200);
  });

  it("blocks a Neon bearer token the moment the account is disabled", async () => {
    const token = await signUp(`um-bearer-${stamp}@lazaada.test`);
    const me = await request(app).get(api("/me")).set(bearer(token)).expect(200);
    await asAdmin("patch", `/users/${me.body.id}/status`).send({ status: "DISABLED" }).expect(200);
    await request(app).get(api("/me")).set(bearer(token)).expect(401);
    await asAdmin("patch", `/users/${me.body.id}/status`).send({ status: "ACTIVE" }).expect(200);
    await request(app).get(api("/me")).set(bearer(token)).expect(200);
    await prisma.user.deleteMany({ where: { id: me.body.id } });
  });

  it("revokes cookie sessions without disabling the account", async () => {
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(200);
    await asAdmin("post", `/users/${ids.b}/revoke-sessions`).expect(200);
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(401);
    const again = await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.b), password: PASSWORD }).expect(200);
    sessions.b = cookieOf(again);
    await request(app).get(api("/me")).set("Cookie", sessions.b).expect(200);
  });

  it("will not disable your own account", async () => {
    const res = await asAdmin("patch", `/users/${adminId}/status`).send({ status: "DISABLED" }).expect(409);
    expect(res.body.error.code).toBe("OWN_ACCOUNT");
  });

  it("rejects a status that does not exist", async () => {
    await asAdmin("patch", `/users/${ids.b}/status`).send({ status: "BANNED" }).expect(400);
  });
});

describe("delete and restore", () => {
  it("needs an explicit confirmation, hides the user, ends their session, and can be undone", async () => {
    await asAdmin("delete", `/users/${ids.noEmail}`).send({}).expect(400);
    const cookie = (await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.noEmail), password: PASSWORD }).expect(200));
    const session = cookieOf(cookie);
    await asAdmin("delete", `/users/${ids.noEmail}`).send({ confirm: true, reason: "test" }).expect(200);
    await request(app).get(api("/me")).set("Cookie", session).expect(401);
    const visible = await asAdmin("get", `/users?q=${phones.noEmail}`).expect(200);
    expect(visible.body.items).toHaveLength(0);
    const deleted = await asAdmin("get", `/users?q=${phones.noEmail}&deleted=deleted`).expect(200);
    expect(deleted.body.items).toHaveLength(1);
    expect(deleted.body.items[0].deletedAt).not.toBeNull();
    // soft delete: the row and its history stay
    expect(await prisma.user.count({ where: { id: ids.noEmail } })).toBe(1);
    await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.noEmail), password: PASSWORD }).expect(401);
    await asAdmin("post", `/users/${ids.noEmail}/restore`).expect(200);
    await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.noEmail), password: PASSWORD }).expect(200);
  });

  it("will not delete your own account", async () => {
    await asAdmin("delete", `/users/${adminId}`).send({ confirm: true }).expect(409);
  });
});

describe("password reset by email link", () => {
  it("refuses when the app address is not configured, and sends nothing", async () => {
    Object.assign(mutableEnv, { APP_ORIGIN: undefined });
    const sent = captureEmail();
    const res = await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(503);
    expect(res.body.error.code).toBe("APP_ORIGIN_MISSING");
    expect(sent).toHaveLength(0);
  });

  it("records a failed delivery honestly when email is not set up", async () => {
    Object.assign(mutableEnv, { APP_ORIGIN: "https://shop.example.test", RESEND_API_KEY: undefined, EMAIL_FROM: undefined });
    const res = await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(502);
    expect(res.body.error.code).toBe("EMAIL_NOT_SENT");
    const row = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: ids.a }, orderBy: { createdAt: "desc" } });
    expect(row.deliveryStatus).toBe("FAILED");
    const detail = await asAdmin("get", `/users/${ids.a}`).expect(200);
    expect(detail.body.reset.lastDeliveryStatus).toBe("FAILED");
  });

  it("refuses accounts that cannot be reset this way", async () => {
    configureEmail();
    const noEmail = await asAdmin("post", `/users/${ids.noEmail}/password-reset`).send({}).expect(409);
    expect(noEmail.body.error.code).toBe("NO_EMAIL");
    // a provider-held password is reset by asking the provider to email its own code
    const provider = await asAdmin("post", `/users/${ids.provider}/password-reset`).send({}).expect(200);
    expect(provider.body.deliveryStatus).toBe("PROVIDER_EMAIL_SENT");
    expect(await prisma.passwordResetToken.count({ where: { userId: ids.provider } })).toBe(0);
    await asAdmin("post", `/users/does-not-exist/password-reset`).send({}).expect(404);
  });

  it("emails a single-use link, stores only a hash, and never echoes the token back", async () => {
    configureEmail();
    const sent = captureEmail();
    const res = await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(`um-a-${stamp}@lazaada.test`);
    const token = tokenIn(sent[0]!.html);
    expect(sent[0]!.html).toContain("https://shop.example.test/reset-password?token=");
    // the response, the stored row and the audit trail carry no token or hash
    const stored = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: ids.a, invalidatedAt: null } });
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(res.body)).not.toContain(token);
    expect(JSON.stringify(res.body)).not.toContain(stored.tokenHash);
    expect(res.body.user.reset).toMatchObject({ hasActiveToken: true, lastDeliveryStatus: "SENT" });
    expect(new Date(res.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000);
    const audit = JSON.stringify(await prisma.adminAction.findMany({ where: { actorId: adminId } }));
    expect(audit).not.toContain(token);
    expect(audit).not.toContain(stored.tokenHash);
    const detail = await asAdmin("get", `/users/${ids.a}`).expect(200);
    expect(JSON.stringify(detail.body)).not.toContain(token);
  });

  it("invalidates the earlier link when a new one is requested, and expires after 30 minutes", async () => {
    configureEmail();
    const sent = captureEmail();
    await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(200);
    await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(200);
    const [first, second] = sent.map((m) => tokenIn(m.html)) as [string, string];
    expect((await request(app).get(api(`/auth/password-reset/confirm?token=${encodeURIComponent(first)}`)).expect(200)).body.valid).toBe(false);
    expect((await request(app).get(api(`/auth/password-reset/confirm?token=${encodeURIComponent(second)}`)).expect(200)).body.valid).toBe(true);
    await prisma.passwordResetToken.updateMany({ where: { userId: ids.a, usedAt: null, invalidatedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).get(api(`/auth/password-reset/confirm?token=${encodeURIComponent(second)}`)).expect(200)).body.valid).toBe(false);
    const late = await request(app).post(api("/auth/password-reset/confirm")).send({ token: second, password: "Another1!pass" }).expect(400);
    expect(late.body.error.code).toBe("RESET_INVALID");
  });

  it("sets the new password once, signs old sessions out, and cannot be replayed", async () => {
    configureEmail();
    const sent = captureEmail();
    await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(200);
    const token = tokenIn(sent[0]!.html);
    const weak = await request(app).post(api("/auth/password-reset/confirm")).send({ token, password: "abc" }).expect(400);
    expect(weak.body.error.code).toBe("WEAK_PASSWORD");
    await request(app).get(api("/me")).set("Cookie", sessions.a).expect(200);
    const NEW = "Brand-new9pass!";
    await request(app).post(api("/auth/password-reset/confirm")).send({ token, password: NEW }).expect(200);
    await request(app).post(api("/auth/password-reset/confirm")).send({ token, password: "Second1!attempt" }).expect(400);
    await request(app).get(api("/me")).set("Cookie", sessions.a).expect(401);
    await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.a), password: PASSWORD }).expect(401);
    await request(app).post(api("/auth/login/phone")).send({ phone: local(phones.a), password: NEW }).expect(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: ids.a } });
    expect(row.passwordChangedAt).not.toBeNull();
  });

  it("does not accept a token for a suspended account, or a guessed one", async () => {
    configureEmail();
    const sent = captureEmail();
    await asAdmin("post", `/users/${ids.a}/password-reset`).send({}).expect(200);
    const token = tokenIn(sent[0]!.html);
    await asAdmin("patch", `/users/${ids.a}/status`).send({ status: "SUSPENDED" }).expect(200);
    expect((await request(app).get(api(`/auth/password-reset/confirm?token=${encodeURIComponent(token)}`)).expect(200)).body.valid).toBe(false);
    await request(app).post(api("/auth/password-reset/confirm")).send({ token, password: "Brand-new9pass!" }).expect(400);
    await asAdmin("patch", `/users/${ids.a}/status`).send({ status: "ACTIVE" }).expect(200);
    expect((await request(app).get(api("/auth/password-reset/confirm?token=not-a-real-token-at-all")).expect(200)).body).toEqual({ valid: false });
    await request(app).post(api("/auth/password-reset/confirm")).send({ token: "not-a-real-token-at-all", password: "Brand-new9pass!" }).expect(400);
  });
});

describe("force password change", () => {
  it("only applies to accounts that have a local password", async () => {
    const res = await asAdmin("post", `/users/${ids.provider}/force-password-change`).expect(409);
    expect(res.body.error.code).toBe("NO_LOCAL_PASSWORD");
    const ok = await asAdmin("post", `/users/${ids.b}/force-password-change`).expect(200);
    expect(ok.body.mustChangePassword).toBe(true);
    await prisma.user.update({ where: { id: ids.b }, data: { mustChangePassword: false } });
  });
});

describe("audit trail", () => {
  it("records each user-management action and filters to them", async () => {
    const all = await asAdmin("get", "/activity?entity=users").expect(200);
    expect(all.body.items.length).toBeGreaterThan(0);
    const actions = (all.body.items as { action: string }[]).map((e) => e.action);
    for (const wanted of ["PATCH /users/", "POST /users/", "DELETE /users/"]) expect(actions.some((a) => a.startsWith(wanted))).toBe(true);
    // a non-user action must not appear in the filtered view
    expect(actions.every((a) => /\/users\//.test(a) || /\/users$/.test(a))).toBe(true);
    await request(app).get(api("/admin/activity?entity=orders")).set(bearer(admin)).expect(400);
    const text = JSON.stringify(all.body);
    for (const secret of ["tokenHash", "scrypt$", "re_test_key"]) expect(text).not.toContain(secret);
  });

  it("never stores a secret field in an audit row", async () => {
    // password-like fields in a request body are redacted before they are stored
    await asAdmin("patch", `/users/${ids.b}/profile`).send({ firstName: "Kofi", password: "SuperSecret!1", token: "abc" }).expect(200);
    const row = await prisma.adminAction.findFirstOrThrow({ where: { actorId: adminId, action: { contains: `/users/${ids.b}/profile` } }, orderBy: { createdAt: "desc" } });
    const text = JSON.stringify(row.changes);
    expect(text).not.toContain("SuperSecret!1");
    expect(text).not.toContain("abc");
  });
});
