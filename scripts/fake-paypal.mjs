// In-memory stand-in for PayPal Orders v2, used by the tests only. Never deploy it.
// It speaks the calls the shop makes (token, create, read, capture, verify-webhook), serves a tiny "PayPal page", and, like
// PayPal, calls the shop back. A wallet payment is only APPROVED here until the shop captures it; a crypto payment is
// collected at once, because that is how PayPal's Pay with Crypto works.
import { Buffer } from "node:buffer";
import { createServer } from "node:http";
import process from "node:process";
import { setTimeout } from "node:timers";
import { pathToFileURL, URL } from "node:url";

export const FAKE_PAYPAL_PORT = 9996;

export function startFakePayPal(port = FAKE_PAYPAL_PORT, options = {}) {
  const clientId = options.clientId ?? process.env.PAYPAL_CLIENT_ID ?? "e2e-paypal-client";
  const secret = options.clientSecret ?? process.env.PAYPAL_CLIENT_SECRET ?? "e2e-paypal-secret";
  const webhookId = options.webhookId ?? process.env.PAYPAL_WEBHOOK_ID ?? "WH-E2E";
  const shop = (options.shopUrl ?? process.env.FAKE_PAYPAL_SHOP_URL ?? "http://localhost:4000").replace(/\/$/, "");
  /** What tests may look at and change. */
  const state = {
    orders: new Map(), created: [], captures: [], tokensIssued: 0, token: "", signatures: new Set(),
    failCreate: 0, failRead: 0, failToken: 0, failVerify: 0, failCapture: 0, captureIssue: "", captureStatus: "COMPLETED", captureDelayMs: 0,
    captureThenDrop: false, sendWebhooks: options.sendWebhooks ?? true,
  };
  let origin = `http://localhost:${port}`;
  let n = 0;

  const view = (o) => ({
    id: o.id,
    intent: "CAPTURE",
    status: o.status,
    purchase_units: [
      {
        reference_id: "default",
        custom_id: o.customId,
        invoice_id: o.invoiceId,
        amount: { currency_code: "USD", value: o.value },
        ...(o.errors ? { most_recent_errors: o.errors } : {}),
        ...(o.capture ? { payments: { captures: [o.capture] } } : {}),
      },
    ],
    links: [
      { rel: "self", method: "GET", href: `${origin}/v2/checkout/orders/${o.id}` },
      { rel: "payer-action", method: "GET", href: `${origin}/checkoutnow?token=${o.id}` },
    ],
  });
  const take = (o, status) => {
    o.capture = { id: `CAP${o.id}`, status, amount: { currency_code: o.currency ?? "USD", value: o.collected ?? o.value }, final_capture: true };
    if (status === "COMPLETED" || status === "PENDING") o.status = "COMPLETED";
  };

  /** Delivers an event the way PayPal does: only a signature it issued itself verifies. */
  async function webhook(type, o) {
    n += 1;
    const sig = `sig-${n}-${o.id}`;
    state.signatures.add(sig);
    const resource = type.startsWith("CHECKOUT.ORDER.")
      ? view(o)
      : { ...o.capture, invoice_id: o.invoiceId, supplementary_data: { related_ids: { order_id: o.id } }, payee: { email_address: "shop@example.com" } };
    const res = await fetch(`${shop}/api/v1/payments/webhooks/paypal`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "paypal-auth-algo": "SHA256withRSA",
        "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1",
        "paypal-transmission-id": `tx-${n}`,
        "paypal-transmission-sig": sig,
        "paypal-transmission-time": new Date().toISOString(),
      },
      body: JSON.stringify({ id: `WH-${n}-${o.id}`, event_type: type, resource }),
    }).catch(() => undefined);
    return res?.status;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const issue = (status, name, code) => json(status, { name, message: "refused", debug_id: "dbg", details: code ? [{ issue: code, description: code }] : [] });
    const html = (body) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><title>Fake PayPal</title><body style="font-family:sans-serif;max-width:420px;margin:40px auto">${body}</body>`);

    if (url.pathname === "/health") return json(200, { ok: true });

    // ---- the page the shopper is sent to ----
    if (url.pathname === "/checkoutnow" || url.pathname === "/approve") {
      const o = state.orders.get(url.searchParams.get("token") ?? "");
      if (!o) return res.writeHead(404).end("no such order");
      const back = (to) => {
        const u = new URL(to);
        u.searchParams.set("token", o.id);
        u.searchParams.set("PayerID", "FAKEPAYER");
        return u.toString();
      };
      if (url.pathname === "/checkoutnow") {
        if (o.status === "COMPLETED") return html("<h1>This payment is finished</h1>");
        return html(`<h1 id="fake-paypal">Fake PayPal</h1>
          <p id="amount">Pay $${o.value} USD</p>
          <p id="source">Source: ${o.source}</p>
          <form method="post" action="/approve?token=${o.id}"><button id="pay" type="submit">Pay now</button></form>
          <p><a id="back" href="${o.cancelUrl}">Cancel and return</a></p>`);
      }
      if (req.method !== "POST") return res.writeHead(405).end();
      if (o.source === "crypto") {
        take(o, "COMPLETED");
        if (state.sendWebhooks) await webhook("PAYMENT.CAPTURE.COMPLETED", o);
      } else {
        o.status = "APPROVED";
        // PayPal's callback and the customer's return race each other for real; let them race here too
        if (state.sendWebhooks) void webhook("CHECKOUT.ORDER.APPROVED", o);
      }
      return res.writeHead(303, { location: back(o.returnUrl) }).end();
    }

    // ---- the API ----
    if (req.method === "POST" && url.pathname === "/v1/oauth2/token") {
      if (state.failToken) return json(state.failToken, { error: "server_error" });
      const expected = `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;
      if (req.headers.authorization !== expected || raw !== "grant_type=client_credentials") return json(401, { error: "invalid_client", error_description: "Client Authentication failed" });
      state.tokensIssued += 1;
      state.token = `A21.${state.tokensIssued}`;
      return json(200, { access_token: state.token, token_type: "Bearer", expires_in: 31668 });
    }
    if (!state.token || req.headers.authorization !== `Bearer ${state.token}`) return json(401, { name: "AUTHENTICATION_FAILURE", message: "Authentication failed" });

    if (req.method === "POST" && url.pathname === "/v1/notifications/verify-webhook-signature") {
      if (state.failVerify) return issue(state.failVerify, "INTERNAL_SERVER_ERROR");
      const body = JSON.parse(raw);
      const good = body.webhook_id === webhookId && state.signatures.has(body.transmission_sig) && Boolean(body.webhook_event);
      return json(200, { verification_status: good ? "SUCCESS" : "FAILURE" });
    }
    if (req.method === "POST" && url.pathname === "/v2/checkout/orders") {
      if (state.failCreate) return issue(state.failCreate, "INTERNAL_SERVER_ERROR");
      const body = JSON.parse(raw);
      state.created.push({ body, headers: req.headers });
      const unit = body.purchase_units[0];
      if ([...state.orders.values()].some((o) => o.invoiceId === unit.invoice_id)) return issue(422, "UNPROCESSABLE_ENTITY", "DUPLICATE_INVOICE_ID");
      const source = Object.keys(body.payment_source)[0];
      if (source === "crypto" && body.processing_instruction !== "ORDER_COMPLETE_ON_PAYMENT_APPROVAL") return issue(400, "INVALID_REQUEST", "INVALID_PARAMETER_VALUE");
      const ctx = body.payment_source[source].experience_context;
      n += 1;
      const o = {
        id: `PP${Date.now()}X${n}`, status: "PAYER_ACTION_REQUIRED", source, value: unit.amount.value, invoiceId: unit.invoice_id, customId: unit.custom_id,
        returnUrl: ctx.return_url, cancelUrl: ctx.cancel_url, capture: null,
      };
      state.orders.set(o.id, o);
      return json(200, view(o));
    }
    const m = /^\/v2\/checkout\/orders\/([A-Z0-9]+)(\/capture)?$/.exec(url.pathname);
    const o = m ? state.orders.get(m[1]) : undefined;
    if (!m || !o) return issue(404, "RESOURCE_NOT_FOUND", "INVALID_RESOURCE_ID");
    if (req.method === "GET" && !m[2]) return state.failRead ? issue(state.failRead, "INTERNAL_SERVER_ERROR") : json(200, view(o));
    if (req.method === "POST" && m[2]) {
      state.captures.push({ id: o.id, requestId: req.headers["paypal-request-id"] });
      if (state.captureDelayMs) await new Promise((r) => setTimeout(r, state.captureDelayMs));
      if (state.failCapture) return issue(state.failCapture, "INTERNAL_SERVER_ERROR");
      if (o.capture) return issue(422, "UNPROCESSABLE_ENTITY", "ORDER_ALREADY_CAPTURED");
      if (o.status !== "APPROVED") return issue(422, "UNPROCESSABLE_ENTITY", "ORDER_NOT_APPROVED");
      if (state.captureIssue) return issue(422, "UNPROCESSABLE_ENTITY", state.captureIssue);
      take(o, state.captureStatus);
      if (state.captureThenDrop) return req.socket.destroy(); // PayPal took the money, the answer got lost
      return json(201, view(o));
    }
    return issue(404, "RESOURCE_NOT_FOUND");
  });
  return new Promise((resolve) =>
    server.listen(port, () => {
      origin = `http://localhost:${server.address().port}`;
      resolve({ server, state, webhook, url: origin, take });
    }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startFakePayPal(Number(process.env.FAKE_PAYPAL_PORT ?? FAKE_PAYPAL_PORT));
  console.log(`fake paypal on :${process.env.FAKE_PAYPAL_PORT ?? FAKE_PAYPAL_PORT}`);
}
