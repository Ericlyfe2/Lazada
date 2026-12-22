// In-memory stand-in for the ZazaPay API, used by the tests only. Never deploy it.
// It follows the integration guide: USD prices (cedis when amount_currency is left out, at GHS_RATE), a 50.00 minimum, a deposit address
// per payment, pending -> underpaid -> confirmed, idempotent creation, and signed webhooks.
import { createServer } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import { URL, pathToFileURL } from "node:url";

export const FAKE_ZAZAPAY_PORT = 9993;
/** Coins for one cedi, as in the public developer docs. */
export const GHS_RATE = 0.08667935;
const CHAINS = ["TRON", "ETHEREUM", "BSC", "POLYGON", "SOLANA", "ARBITRUM", "OPTIMISM", "BASE", "AVALANCHE", "TON", "STELLAR", "PLASMA"];

export function startFakeZazapay(port = 0, { apiKey = "sk_live_test_zazapay", webhookSecret = "zaza-test-secret", shopUrl = "http://localhost:4000" } = {}) {
  // failCreate: HTTP statuses to answer the next create calls with. A 502 still creates the payment, like a lost answer.
  const state = { payments: new Map(), byKey: new Map(), created: [], keys: [], failCreate: [], lookups: 0, failLookup: 0, busy: 0, blocked: 0, ghsRate: GHS_RATE, balances: [{ asset: "USDT", available: "12.500000", reserved: "0.000000" }], payouts: [], noWalletScope: false };

  const find = (ref) => state.payments.get(ref) ?? [...state.payments.values()].find((p) => p.reference === ref);
  const lookupView = (p) => ({
    id: p.id, reference: p.reference, asset: p.asset, chain: p.chain, amount: p.price, price_amount: p.price, price_currency: p.currency,
    received_amount: p.received.toFixed(6), status: p.status, address: p.address, metadata: p.metadata,
    credited_at: p.status === "confirmed" ? p.updatedAt : null, created_at: p.createdAt, updated_at: p.updatedAt,
  });
  const createView = (p) => ({
    id: p.id, reference: p.reference, status: p.status, asset: p.asset, chain: p.chain,
    amount: { source: p.price.toFixed(2), source_currency: p.currency, pay: p.pay.toFixed(6), pay_unit: p.asset },
    rate: p.currency === "USD" ? { base_currency: "USD", target_currency: p.asset, rate: "1", rate_type: "fixed", expires_in_seconds: 0 } : { base_currency: "GHS", target_currency: p.asset, rate: String(p.pay / p.price), rate_type: "sell_rate", expires_in_seconds: 300 },
    payment: { type: "address", address: p.address }, created_at: p.createdAt,
  });

  /** A customer's transfer arrives. */
  const receive = (ref, amount) => {
    const p = find(ref);
    p.received = Math.round((p.received + amount) * 1e6) / 1e6;
    p.status = p.received + 0.005 >= p.pay ? "confirmed" : "underpaid";
    p.updatedAt = new Date().toISOString();
    return p;
  };

  const sign = (timestamp, body, secret = webhookSecret) => createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const webhook = async (event, data, options = {}) => {
    const body = JSON.stringify({ event, data });
    const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
    const res = await fetch(`${options.shopUrl ?? shopUrl}/api/v1/payments/webhooks/zazapay`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-zazapay-event": event, "x-zazapay-timestamp": timestamp, "x-zazapay-signature": options.signature ?? sign(timestamp, body) },
      body,
    });
    return res.status;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const send = (status, body) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const ok = (status, message, data, more = {}) => send(status, { success: true, message, data, ...more });
    const no = (status, message) => send(status, { success: false, message });
    if (url.pathname === "/health") return ok(200, "ok", {});
    if (req.headers.authorization !== `Bearer ${apiKey}`) return no(401, "valid live api key required");

    if (state.blocked > 0) {
      // What a firewall in front of ZazaPay sends: a web page, not ZazaPay's own JSON.
      state.blocked -= 1;
      res.writeHead(403, { "content-type": "text/html; charset=UTF-8", "cf-ray": "9abc123def456789-IAD", "cf-mitigated": "challenge" });
      return void res.end("<!DOCTYPE html><html><title>Just a moment...</title></html>");
    }
    if (state.busy > 0) { state.busy -= 1; return no(429, "too many requests - try again later"); }
    if (req.method === "GET" && url.pathname === "/tenant/wallets/balances") return state.noWalletScope ? no(403, "api key is missing the required scope wallets:read") : ok(200, "balances retrieved", state.balances);
    if (req.method === "GET" && url.pathname === "/tenant/payouts") return ok(200, "payouts retrieved", state.payouts);

    if (req.method === "POST" && url.pathname === "/tenant/payments/stablecoin") {
      let text = "";
      for await (const c of req) text += c;
      const b = JSON.parse(text);
      const key = req.headers["idempotency-key"] ?? b.idempotency_key;
      state.created.push(b);
      state.keys.push(key);
      const fail = state.failCreate.shift();
      if (fail && fail !== 502) return no(fail, fail === 403 ? "ip address is not allowed for this tenant" : "a supported stablecoin chain is required");
      const before = state.byKey.get(key);
      if (before) return ok(200, "payment already processed", createView(before));
      if (!["USDT", "USDC"].includes(b.asset)) return no(400, "asset must be USDT or USDC");
      if (!CHAINS.includes(b.chain)) return no(400, "a supported stablecoin chain is required");
      const currency = b.amount_currency ?? "GHS";
      if (currency === "USD" && b.amount < 50) return no(400, "minimum payment is 50.00 USD");
      if (find(b.reference)) return no(409, "payment reference already exists");
      const now = new Date().toISOString();
      const id = randomUUID();
      const p = { id, reference: b.reference, asset: b.asset, chain: b.chain, price: b.amount, pay: currency === "USD" ? b.amount : Math.round(b.amount * state.ghsRate * 1e6) / 1e6, currency, received: 0, status: "pending", address: `TFake${id.replaceAll("-", "").slice(0, 29)}`, metadata: b.metadata ?? {}, createdAt: now, updatedAt: now };
      state.payments.set(id, p);
      if (key) state.byKey.set(key, p);
      if (fail === 502) return no(502, "upstream error");
      return ok(201, "payment created", createView(p));
    }

    if (req.method === "GET" && url.pathname === "/tenant/payments") {
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const page = Number(url.searchParams.get("page") ?? 1);
      const all = [...state.payments.values()].reverse();
      return ok(200, "payments retrieved", all.slice((page - 1) * limit, page * limit).map(lookupView), { pagination: { total: all.length, limit, offset: (page - 1) * limit } });
    }

    const one = /^\/tenant\/payments\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && one) {
      state.lookups += 1;
      if (state.failLookup > 0) { state.failLookup -= 1; return no(502, "upstream error"); }
      const p = find(decodeURIComponent(one[1]));
      return p ? ok(200, "payment retrieved", lookupView(p)) : no(404, "payment not found");
    }

    return no(404, "not found");
  });

  return new Promise((resolve) =>
    server.listen(port, () => resolve({ server, state, url: `http://localhost:${server.address().port}`, find, receive, webhook, lookupView, close: () => new Promise((r) => server.close(() => r())) })),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startFakeZazapay(Number(process.env.FAKE_ZAZAPAY_PORT ?? FAKE_ZAZAPAY_PORT));
  console.log(`fake zazapay on :${process.env.FAKE_ZAZAPAY_PORT ?? FAKE_ZAZAPAY_PORT}`);
}
