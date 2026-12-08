import { createServer } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/createApp.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";

/**
 * Facebook Login end-to-end against a stand-in Graph API. The point is that the API — not the
 * browser — validates the token and the profile, then issues its own signed session cookie.
 */
const GRAPH_PORT = 9997;
const email = `fb-${Date.now()}@lazaada.test`;
const app = createApp();

let graph: ReturnType<typeof createServer>;

function cookieOf(res: { headers: Record<string, unknown> }, name: string): string {
  const all = res.headers["set-cookie"] as string[] | undefined;
  return (all ?? []).find((c) => c.startsWith(`${name}=`))?.split(";")[0] ?? "";
}

beforeAll(async () => {
  graph = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const send = (body: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (path.endsWith("/oauth/access_token")) return send({ access_token: "fb-access-token", token_type: "bearer" });
    if (path.endsWith("/debug_token")) return send({ data: { is_valid: true, app_id: "test-app", user_id: "fb-user-1" } });
    if (path.endsWith("/me")) return send({ id: "fb-user-1", name: "Kofi Mensah", email });
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) => graph.listen(GRAPH_PORT, resolve));
  await prisma.user.deleteMany({ where: { email } });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email } });
  await new Promise<void>((resolve) => graph.close(() => resolve()));
});

describe("facebook sign-in writes no account before it is configured", () => {
  it("reports the provider as unavailable and refuses to start", async () => {
    env.FACEBOOK_APP_ID = undefined;
    env.FACEBOOK_APP_SECRET = undefined;
    const providers = await request(app).get("/api/v1/auth/providers").expect(200);
    expect(providers.body.facebook).toBe(false);
    const start = await request(app).post("/api/v1/auth/facebook/start").send({}).expect(503);
    expect(start.body.error.code).toBe("AUTH_NOT_CONFIGURED");
  });
});

describe("facebook sign-in", () => {
  beforeAll(() => {
    env.FACEBOOK_APP_ID = "test-app";
    env.FACEBOOK_APP_SECRET = "test-secret";
    env.FACEBOOK_GRAPH_URL = `http://localhost:${GRAPH_PORT}`;
    env.FACEBOOK_API_VERSION = "v21.0";
    env.WEB_ORIGIN = "http://localhost:5173";
  });

  it("starts with a state cookie and the app's client id", async () => {
    const providers = await request(app).get("/api/v1/auth/providers").expect(200);
    expect(providers.body.facebook).toBe(true);

    const res = await request(app).post("/api/v1/auth/facebook/start").send({ next: "/orders" }).expect(200);
    const url = new URL(res.body.url as string);
    expect(url.searchParams.get("client_id")).toBe("test-app");
    expect(url.searchParams.get("scope")).toContain("email");
    expect(url.searchParams.get("state")).toMatch(/^[a-f0-9]{32}$/);
    expect(cookieOf(res, "lz_fb_state")).not.toBe("");
  });

  it("rejects a callback whose state does not match the browser", async () => {
    const res = await request(app).get("/api/v1/auth/facebook/callback?code=abc&state=wrong").expect(303);
    expect(res.headers.location).toBe("http://localhost:5173/login?oauth=failed");
  });

  it("sends a cancelled authorization back to sign in without an error page", async () => {
    const res = await request(app)
      .get("/api/v1/auth/facebook/callback?error=access_denied&state=x")
      .expect(303);
    expect(res.headers.location).toBe("http://localhost:5173/login?oauth=cancelled");
  });

  it("verifies the profile and creates one session that /me accepts", async () => {
    const start = await request(app).post("/api/v1/auth/facebook/start").send({ next: "/orders" }).expect(200);
    const state = new URL(start.body.url as string).searchParams.get("state") ?? "";
    const stateCookie = cookieOf(start, "lz_fb_state");

    const callback = await request(app)
      .get(`/api/v1/auth/facebook/callback?code=code-1&state=${state}`)
      .set("Cookie", stateCookie)
      .expect(303);
    expect(callback.headers.location).toBe("http://localhost:5173/auth/callback?next=%2Forders");

    const sessionCookie = cookieOf(callback, "lz_session");
    expect(sessionCookie).not.toBe("");

    const me = await request(app).get("/api/v1/me").set("Cookie", sessionCookie).expect(200);
    expect(me.body).toMatchObject({ email, firstName: "Kofi", lastName: "Mensah" });

    // A second sign-in reuses the same account instead of creating a duplicate.
    const again = await request(app).post("/api/v1/auth/facebook/start").send({}).expect(200);
    const againState = new URL(again.body.url as string).searchParams.get("state") ?? "";
    const second = await request(app)
      .get(`/api/v1/auth/facebook/callback?code=code-2&state=${againState}`)
      .set("Cookie", cookieOf(again, "lz_fb_state"))
      .expect(303);
    const secondMe = await request(app).get("/api/v1/me").set("Cookie", cookieOf(second, "lz_session")).expect(200);
    expect(secondMe.body.id).toBe(me.body.id);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it("clears the session cookie on logout", async () => {
    const start = await request(app).post("/api/v1/auth/facebook/start").send({}).expect(200);
    const state = new URL(start.body.url as string).searchParams.get("state") ?? "";
    const callback = await request(app)
      .get(`/api/v1/auth/facebook/callback?code=code-3&state=${state}`)
      .set("Cookie", cookieOf(start, "lz_fb_state"))
      .expect(303);

    const out = await request(app).post("/api/v1/auth/logout").set("Cookie", cookieOf(callback, "lz_session")).expect(204);
    expect(String(out.headers["set-cookie"])).toContain("lz_session=;");
  });

  it("does not join a password account by email, which nobody had to prove they own", async () => {
    await prisma.user.update({ where: { email }, data: { facebookId: null, authId: `squatter-${Date.now()}` } });
    const start = await request(app).post("/api/v1/auth/facebook/start").send({}).expect(200);
    const state = new URL(start.body.url as string).searchParams.get("state") ?? "";
    const res = await request(app)
      .get(`/api/v1/auth/facebook/callback?code=code-4&state=${state}`)
      .set("Cookie", cookieOf(start, "lz_fb_state"))
      .expect(303);
    expect(res.headers.location).toBe("http://localhost:5173/login?oauth=failed");
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).facebookId).toBeNull();
  });

  it("ignores a forged session cookie", async () => {
    await request(app).get("/api/v1/me").set("Cookie", "lz_session=not.a.real.token").expect(401);
  });
});
