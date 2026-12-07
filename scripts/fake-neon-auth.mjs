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
    const head = `${b64({ alg: "EdDSA", kid: "test" })}.${b64({ sub: u.id, email: u.email, emailVerified: false, iss: origin, aud: origin, iat: now, exp: now + 900 })}`;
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
    const pub = (u) => ({ id: u.id, email: u.email, name: u.name, emailVerified: false, createdAt: u.createdAt, updatedAt: u.createdAt });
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
      const u = { id: randomUUID(), email: body.email, name: body.name, password: body.password, createdAt: new Date().toISOString() };
      users.set(u.email, u);
      return signIn(u);
    }
    if (path === "/sign-in/email") {
      const u = users.get(body.email);
      if (!u || u.password !== body.password) return send(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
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
