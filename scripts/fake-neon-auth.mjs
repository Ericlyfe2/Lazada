// In-memory stand-in for Neon Auth, used by tests and CI only. Never deploy it.
import { createServer } from "node:http";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { Buffer } from "node:buffer";
import { pathToFileURL, URL } from "node:url";

export const FAKE_PORT = 9998;
export const FAKE_AUTH_URL = `http://localhost:${FAKE_PORT}/neondb/auth`;

export function startFakeNeonAuth(port = FAKE_PORT) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const origin = `http://localhost:${port}`;
  const users = new Map(); // email -> user
  const sessions = new Map(); // token -> user
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const jwt = (u) => {
    const now = Math.floor(Date.now() / 1000);
    const head = `${b64({ alg: "EdDSA", kid: "test" })}.${b64({ sub: u.id, email: u.email, emailVerified: u.emailVerified === true, iss: origin, aud: origin, iat: now, exp: now + 900 })}`;
    return `${head}.${sign(null, Buffer.from(head), privateKey).toString("base64url")}`;
  };

  const server = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] ?? "content-type");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    const path = new URL(req.url, origin).pathname.replace("/neondb/auth", "");
    const send = (status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    const cookie = /fake_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const user = sessions.get(cookie);
    const pub = (u) => ({ id: u.id, email: u.email, name: u.name, emailVerified: u.emailVerified === true, createdAt: u.createdAt, updatedAt: u.createdAt });
    const session = (u, token) => ({ id: token, token, userId: u.id, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: u.createdAt, updatedAt: u.createdAt });
    const signIn = (u) => {
      const token = randomUUID();
      sessions.set(token, u);
      send(200, { token, user: pub(u) }, { "set-cookie": `fake_session=${token}; Path=/; HttpOnly; SameSite=Lax` });
    };
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};

    if (path === "/.well-known/jwks.json") return send(200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", alg: "EdDSA" }] });
    if (path === "/sign-up/email") {
      if (users.has(body.email)) return send(422, { code: "USER_ALREADY_EXISTS", message: "User already exists" });
      // As in the real project, a session normally means a verified address. @unverified.test must verify
      // first; @open.test behaves like a project with "require verification" switched off.
      const requiresVerification = String(body.email).endsWith("@unverified.test");
      const emailVerified = !requiresVerification && !String(body.email).endsWith("@open.test");
      const u = { id: randomUUID(), email: body.email, name: body.name, password: body.password, emailVerified, createdAt: new Date().toISOString() };
      users.set(u.email, u);
      if (requiresVerification) return send(200, { user: pub(u), token: null });
      return signIn(u);
    }
    if (path === "/email-otp/send-verification-otp") {
      if (!users.has(body.email)) return send(422, { code: "USER_NOT_FOUND", message: "User not found" });
      return send(200, { success: true });
    }
    if (path === "/email-otp/verify-email") {
      const u = users.get(body.email);
      if (!u) return send(404, { code: "USER_NOT_FOUND", message: "User not found" });
      if (body.otp !== "123456") return send(400, { code: "INVALID_OTP", message: "Invalid OTP" });
      u.emailVerified = true;
      return signIn(u);
    }
    if (path === "/email-otp/request-password-reset") {
      return send(200, { success: true });
    }
    if (path === "/email-otp/reset-password") {
      const u = users.get(body.email);
      if (!u) return send(400, { code: "INVALID_OTP", message: "Invalid OTP" });
      if (body.otp !== "123456") return send(400, { code: "INVALID_OTP", message: "Invalid OTP" });
      u.password = body.password;
      return send(200, { success: true });
    }
    if (path === "/update-user") {
      if (!user) return send(401, { message: "Unauthorized" });
      if (typeof body.name === "string") user.name = body.name;
      return send(200, { user: pub(user) });
    }
    if (path === "/sign-in/email") {
      const u = users.get(body.email);
      if (!u || u.password !== body.password) return send(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
      // the live project's wording
      if (u.email.endsWith("@unverified.test") && !u.emailVerified) return send(403, { message: "Email verification required" });
      return signIn(u);
    }
    if (path === "/sign-out") {
      sessions.delete(cookie);
      return send(200, { success: true }, { "set-cookie": "fake_session=; Path=/; Max-Age=0" });
    }
    if (path === "/get-session") {
      return user ? send(200, { user: pub(user), session: session(user, cookie) }, { "set-auth-jwt": jwt(user), "access-control-expose-headers": "set-auth-jwt" }) : send(200, null);
    }
    if (path === "/token") return user ? send(200, { token: jwt(user) }) : send(401, { message: "Unauthorized" });
    send(404, { message: "Not found" });
  });
  return new Promise((resolve, reject) => server.once("error", reject).listen(port, () => resolve(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startFakeNeonAuth();
  console.log(`fake Neon Auth on ${FAKE_AUTH_URL}`);
}
