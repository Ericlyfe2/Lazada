// In-memory stand-in for Stripe Checkout, used by the browser tests only. Never deploy it.
// It speaks the few Checkout Session calls the shop makes, serves a tiny "Stripe payment page", and, like Stripe,
// delivers a signed webhook to the shop when the page is paid.
import { createServer } from "node:http";
import { createHmac } from "node:crypto";
import process from "node:process";
import { pathToFileURL, URL, URLSearchParams } from "node:url";

export const FAKE_STRIPE_PORT = 9997;
const KEY = process.env.STRIPE_SECRET_KEY ?? "sk_test_e2e_fake_key";
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "whsec_e2e_fake_secret";
const SHOP = (process.env.FAKE_STRIPE_SHOP_URL ?? "http://localhost:4000").replace(/\/$/, "");

export function startFakeStripe(port = FAKE_STRIPE_PORT) {
  const origin = `http://localhost:${port}`;
  const sessions = new Map();
  let n = 0;

  const view = (s) => ({
    id: s.id,
    url: s.status === "open" ? `${origin}/c/pay/${s.id}` : null,
    status: s.status,
    payment_status: s.paid ? "paid" : "unpaid",
    amount_total: s.amount,
    currency: s.currency,
    client_reference_id: s.ref,
    payment_intent: { id: `pi_${s.id}`, status: s.paid ? "succeeded" : "requires_payment_method" },
  });

  async function webhook(s, type) {
    const raw = JSON.stringify({ id: `evt_${s.id}_${type}`, type, data: { object: { id: s.id, client_reference_id: s.ref } } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", WEBHOOK_SECRET).update(`${t}.${raw}`).digest("hex");
    await fetch(`${SHOP}/api/v1/payments/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${v1}` },
      body: raw,
    }).catch(() => undefined);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const html = (body) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><title>Fake Stripe</title><body style="font-family:sans-serif;max-width:420px;margin:40px auto">${body}</body>`);

    if (url.pathname === "/health") return json(200, { ok: true });

    // ---- the payment page the shopper is sent to ----
    const page = /^\/c\/pay\/([^/]+)$/.exec(url.pathname);
    if (page && req.method === "GET") {
      const s = sessions.get(page[1]);
      if (!s) return res.writeHead(404).end("no such session");
      if (s.status !== "open") return html(`<h1>This page has expired</h1>`);
      return html(`<h1 id="fake-stripe">Fake Stripe</h1>
        <p id="amount">Pay $${(s.amount / 100).toFixed(2)} ${s.currency.toUpperCase()}</p>
        <p id="methods">Methods: ${s.methods.join(", ")}</p>
        <form method="post" action="/c/pay/${s.id}/pay"><button id="pay" type="submit">Pay</button></form>
        <p><a id="back" href="${s.cancelUrl}">Back to the shop</a></p>`);
    }
    const payPost = /^\/c\/pay\/([^/]+)\/pay$/.exec(url.pathname);
    if (payPost && req.method === "POST") {
      const s = sessions.get(payPost[1]);
      if (!s || s.status !== "open") return res.writeHead(404).end("closed");
      s.status = "complete";
      s.paid = true;
      await webhook(s, "checkout.session.completed");
      return res.writeHead(303, { location: s.successUrl }).end();
    }

    // ---- the API ----
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
    if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
      const f = new URLSearchParams(raw);
      n += 1;
      const s = {
        id: `cs_test_e2e_${Date.now()}_${n}`,
        status: "open",
        paid: false,
        amount: Number(f.get("line_items[0][price_data][unit_amount]")),
        currency: f.get("line_items[0][price_data][currency]") ?? "usd",
        ref: f.get("client_reference_id") ?? "",
        successUrl: f.get("success_url") ?? "",
        cancelUrl: f.get("cancel_url") ?? "",
        methods: [f.get("payment_method_types[0]"), f.get("payment_method_types[1]")].filter(Boolean),
      };
      sessions.set(s.id, s);
      return json(200, view(s));
    }
    const m = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(url.pathname);
    const s = m ? sessions.get(m[1]) : undefined;
    if (!s) return json(404, { error: { type: "invalid_request_error", code: "resource_missing", message: "No such session" } });
    if (req.method === "GET") return json(200, view(s));
    if (req.method === "POST" && m[2] === "/expire") {
      if (s.status !== "open") return json(400, { error: { type: "invalid_request_error", message: "Only open sessions can be expired" } });
      s.status = "expired";
      return json(200, view(s));
    }
    return json(404, { error: { message: "unknown" } });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startFakeStripe(Number(process.env.FAKE_STRIPE_PORT ?? FAKE_STRIPE_PORT));
  console.log(`fake stripe on :${process.env.FAKE_STRIPE_PORT ?? FAKE_STRIPE_PORT}`);
}
