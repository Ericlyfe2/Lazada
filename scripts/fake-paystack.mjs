// In-memory stand-in for Paystack, used by the tests only. Never deploy it.
// It speaks the two calls the shop makes (initialize, verify), serves a tiny "Paystack page" and, like Paystack, sends a
// signed charge.success when the page is paid. Shapes follow github.com/PaystackOSS/openapi.
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";

export const FAKE_PAYSTACK_PORT = 9995;

export function startFakePaystack(port = FAKE_PAYSTACK_PORT, options = {}) {
  const key = options.secretKey ?? process.env.PAYSTACK_SECRET_KEY ?? "sk_test_e2e_paystack";
  const currencies = options.currencies ?? ["GHS"];
  const shop = (options.shopUrl ?? process.env.FAKE_PAYSTACK_SHOP_URL ?? "http://localhost:4000").replace(/\/$/, "");
  /** What tests may look at and change. */
  const state = { transactions: new Map(), created: [], verified: 0, failInitialize: 0, failVerify: 0, failList: 0, listed: [], rateLimitReset: "2" };
  let origin = `http://localhost:${port}`;
  let n = 0;

  const view = (t) => ({
    id: t.id, domain: "test", status: t.status, reference: t.reference, amount: t.amount, currency: t.currency, requested_amount: t.requested, fees: t.fees,
    channel: t.status === "success" ? "mobile_money" : null, gateway_response: t.status === "success" ? "Approved" : "The transaction was not completed",
    created_at: t.createdAt, customer: { email: t.email }, authorization: { last4: "4081" },
  });

  /** Sends an event signed with the secret key. `signature: null` leaves it off; any other text is used as it is. */
  async function webhook(t, { event = "charge.success", signature, headers = {} } = {}) {
    const body = JSON.stringify({ event, data: view(t) });
    const sig = signature === undefined ? createHmac("sha512", key).update(body).digest("hex") : signature;
    const extra = typeof headers === "function" ? headers(body) : headers;
    const res = await fetch(`${shop}/api/v1/payments/webhooks/paystack`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(sig ? { "x-paystack-signature": sig } : {}), ...extra },
      body,
    }).catch(() => undefined);
    return res?.status;
  }
  const pay = (t) => {
    t.status = "success";
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const json = (status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    const fail = (status, message, code) => json(status, { status: false, message, type: "validation_error", code });
    const limited = () => json(429, { status: false, message: "Rate limit exceeded!", type: "api_error", code: "rate_limited" }, { "x-ratelimit-reset": state.rateLimitReset });
    const html = (body) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><title>Fake Paystack</title><body style="font-family:sans-serif;max-width:420px;margin:40px auto">${body}</body>`);

    if (url.pathname === "/health") return json(200, { status: true });

    // ---- the page the shopper is sent to ----
    const page = /^\/page\/([^/]+)(\/pay)?$/.exec(url.pathname);
    if (page) {
      const t = state.transactions.get(page[1]);
      if (!t) return res.writeHead(404).end("no such transaction");
      if (!page[2]) {
        if (t.status === "success") return html("<h1>This payment is finished</h1>");
        return html(`<h1 id="fake-paystack">Fake Paystack</h1><p id="amount">Pay ${t.currency} ${(t.amount / 100).toFixed(2)}</p><p id="email">${t.email}</p>
          <form method="post" action="/page/${t.reference}/pay"><button id="pay" type="submit">Pay</button></form><p><a id="back" href="${t.cancelUrl}">Cancel</a></p>`);
      }
      pay(t);
      await webhook(t);
      const back = new URL(t.callbackUrl);
      back.searchParams.set("trxref", t.reference);
      back.searchParams.set("reference", t.reference);
      return res.writeHead(303, { location: back.toString() }).end();
    }

    // ---- the API ----
    if (req.headers.authorization !== `Bearer ${key}`) return fail(401, "Invalid key", "invalid_Key");
    if (req.method === "POST" && url.pathname === "/transaction/initialize") {
      if (state.failInitialize === 429) return limited();
      if (state.failInitialize) return fail(state.failInitialize, "down");
      const b = JSON.parse(raw);
      state.created.push(b);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email ?? "")) return fail(400, "Invalid Email Address Passed", "invalid_email_address");
      if (typeof b.amount !== "string" || !/^[1-9]\d*$/.test(b.amount)) return fail(400, "Invalid Amount Sent", "invalid_amount");
      if (!currencies.includes(b.currency)) return fail(403, "Currency not supported by merchant", "unsupported_currency");
      if (!/^[A-Za-z0-9\-.=]+$/.test(b.reference) || state.transactions.has(b.reference)) return fail(400, "Duplicate Transaction Reference", "duplicate_reference");
      if (typeof b.metadata !== "string") return fail(400, "Invalid metadata", "invalid_metadata");
      n += 1;
      const amount = Number(b.amount);
      const t = {
        id: 4099260000 + n, status: "abandoned", reference: b.reference, amount, requested: amount, fees: null, currency: b.currency, email: b.email,
        callbackUrl: b.callback_url, cancelUrl: JSON.parse(b.metadata).cancel_action, createdAt: new Date().toISOString(),
      };
      state.transactions.set(t.reference, t);
      return json(200, { status: true, message: "Authorization URL created", data: { authorization_url: `${origin}/page/${t.reference}`, access_code: `ac_${n}`, reference: t.reference } });
    }
    const m = /^\/transaction\/verify\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && m) {
      state.verified += 1;
      if (state.failVerify === 429) return limited();
      if (state.failVerify) return fail(state.failVerify, "down");
      const t = state.transactions.get(m[1]);
      return t ? json(200, { status: true, message: "Verification successful", data: view(t) }) : fail(400, "Transaction reference not found.", "transaction_not_found");
    }
    if (req.method === "GET" && url.pathname === "/transaction") {
      if (state.failList) return fail(state.failList, "down");
      const [size, at] = [Number(url.searchParams.get("perPage") ?? 50), Number(url.searchParams.get("page") ?? 1)];
      const all = [...state.transactions.values()].filter((t) => t.status === url.searchParams.get("status") && t.createdAt >= (url.searchParams.get("from") ?? "")).reverse();
      state.listed.push(at);
      return json(200, { status: true, message: "Transactions retrieved", data: all.slice((at - 1) * size, at * size).map(view), meta: { perPage: size, page: at, pageCount: Math.ceil(all.length / size) } });
    }
    return fail(404, "Entity not found");
  });
  return new Promise((resolve) =>
    server.listen(port, () => {
      origin = `http://localhost:${server.address().port}`;
      resolve({ server, state, webhook, pay, url: origin });
    }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startFakePaystack(Number(process.env.FAKE_PAYSTACK_PORT ?? FAKE_PAYSTACK_PORT));
  console.log(`fake paystack on :${process.env.FAKE_PAYSTACK_PORT ?? FAKE_PAYSTACK_PORT}`);
}
