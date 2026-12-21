import { Router, type Request } from "express";
import { paymentInitiateSchema, usdtTxidSchema } from "@lazaada/shared";
import { parse, param, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { cancelAttempt, getAttempt, initiatePayment, listMethods, refreshAttempt, submitUsdtTxid } from "./service.js";
import { env } from "../../config/env.js";
import { originOf } from "../../lib/seo.js";
import { handleMtnCallback, handlePayPalWebhook, handlePaystackWebhook, handleStripeWebhook, handleTelecelCallback, handleZazapayWebhook } from "./webhooks.js";

export const paymentsRouter = Router();

/**
 * Where a hosted payment page sends the shopper back to. The configured site address wins; failing that, the page the request came from
 * if it is one of the allowed origins (the dev server proxies the API, so the API's own address is the wrong one); failing
 * that, the address this request reached. A shopper cannot point it at another site.
 */
function returnOrigin(req: Request): string {
  const configured = env.WEB_ORIGIN ?? env.APP_ORIGIN;
  if (configured) return configured.replace(/\/$/, "");
  const from = req.header("origin");
  if (from && env.CORS_ORIGIN.split(",").includes(from)) return from.replace(/\/$/, "");
  return originOf(req);
}

/** Public: what the checkout screen may offer right now, with an exact reason when it cannot. */
paymentsRouter.get("/payments/methods", rateLimit(120, 60_000), async (_req, res) => {
  res.json(await listMethods());
});

/** Starts an online collection against an order the caller owns. The amount comes from the order. */
paymentsRouter.post("/orders/:id/payments", rateLimit(20, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const body = parse(paymentInitiateSchema, req.body);
  res.status(201).json(await initiatePayment(userId, param(req, "id"), body, returnOrigin(req)));
});

paymentsRouter.get("/payments/attempts/:id", rateLimit(120, 60_000), async (req, res) => {
  res.json(await getAttempt(requireUser(req), param(req, "id")));
});

/** Polls the provider again and returns the verified state. Safe to call repeatedly. */
paymentsRouter.post("/payments/attempts/:id/refresh", rateLimit(60, 60_000), async (req, res) => {
  res.json(await refreshAttempt(requireUser(req), param(req, "id")));
});

paymentsRouter.post("/payments/attempts/:id/cancel", rateLimit(20, 60_000), async (req, res) => {
  res.json(await cancelAttempt(requireUser(req), param(req, "id")));
});

/** Submits the buyer's USDT transaction hash for a pending crypto attempt, then verifies it on-chain. */
paymentsRouter.post("/payments/attempts/:id/txid", rateLimit(30, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const { txid } = parse(usdtTxidSchema, req.body);
  res.json(await submitUsdtTxid(userId, param(req, "id"), txid));
});

/* ------------------------------------------------------------------ *
 * Provider callbacks
 * ------------------------------------------------------------------ */

/** MTN callbacks are unsigned, so this only triggers a verified status re-query. Always 200. */
paymentsRouter.post("/payments/webhooks/mtn", rateLimit(300, 60_000), async (req, res) => {
  const rawBody = raw(req);
  const result = await handleMtnCallback(req.body, rawBody);
  res.status(200).json({ received: true, duplicate: result.duplicate ?? false });
});

/** Telecel aggregator callbacks are HMAC-signed over the raw body. */
paymentsRouter.post("/payments/webhooks/telecel", rateLimit(300, 60_000), async (req, res) => {
  const rawBody = raw(req);
  const signature = req.header("x-signature") ?? null;
  const result = await handleTelecelCallback(rawBody, signature);
  res.status(result.ok ? 200 : 401).json({ received: result.ok, duplicate: result.duplicate ?? false });
});

/** Stripe signs the exact bytes it sends, so the raw body is what gets checked. 400 = bad signature, 500 = please retry. */
paymentsRouter.post("/payments/webhooks/stripe", rateLimit(300, 60_000), async (req, res) => {
  const result = await handleStripeWebhook(raw(req), req.header("stripe-signature") ?? null);
  if (!result.ok) return void res.status(400).json({ received: false });
  if (result.retry) return void res.status(500).json({ received: false, retry: true });
  res.status(200).json({ received: true, duplicate: result.duplicate ?? false });
});

/** PayPal is asked whether it sent these exact bytes. 400 = it did not, 500 = please deliver again. */
paymentsRouter.post("/payments/webhooks/paypal", rateLimit(300, 60_000), async (req, res) => {
  const result = await handlePayPalWebhook(raw(req), (name) => req.header(name) ?? null);
  if (!result.ok) return void res.status(400).json({ received: false });
  if (result.retry) return void res.status(500).json({ received: false, retry: true });
  res.status(200).json({ received: true, duplicate: result.duplicate ?? false });
});

/** Paystack signs the exact bytes it sends. 400 = bad signature, 500 = please deliver again. */
paymentsRouter.post("/payments/webhooks/paystack", rateLimit(300, 60_000), async (req, res) => {
  const result = await handlePaystackWebhook(raw(req), (name) => req.header(name) ?? null);
  if (!result.ok) return void res.status(400).json({ received: false });
  if (result.retry) return void res.status(500).json({ received: false, retry: true });
  res.status(200).json({ received: true, duplicate: result.duplicate ?? false });
});

/** ZazaPay signs the time and the exact bytes. 401 = bad or old signature, 500 = please deliver again. */
paymentsRouter.post("/payments/webhooks/zazapay", rateLimit(300, 60_000), async (req, res) => {
  const result = await handleZazapayWebhook(raw(req), (name) => req.header(name) ?? null);
  if (!result.ok) return void res.status(401).json({ received: false });
  if (result.retry) return void res.status(500).json({ received: false, retry: true });
  res.status(200).json({ received: true, duplicate: result.duplicate ?? false });
});

function raw(req: Request): string {
  const buffered = (req as Request & { rawBody?: Buffer }).rawBody;
  if (buffered) return buffered.toString("utf8");
  // A caller that did not pass through the JSON body reader: replay what Express parsed.
  return JSON.stringify(req.body ?? {});
}
