import { Router, type Request } from "express";
import { paymentInitiateSchema } from "@lazaada/shared";
import { parse, param, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { cancelAttempt, getAttempt, initiatePayment, listMethods, refreshAttempt } from "./service.js";
import { handleMtnCallback, handleTelecelCallback } from "./webhooks.js";

export const paymentsRouter = Router();

/** Public: what the checkout screen may offer right now, with an exact reason when it cannot. */
paymentsRouter.get("/payments/methods", rateLimit(120, 60_000), (_req, res) => {
  res.json(listMethods());
});

/** Starts an online collection against an order the caller owns. The amount comes from the order. */
paymentsRouter.post("/orders/:id/payments", rateLimit(20, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const body = parse(paymentInitiateSchema, req.body);
  res.status(201).json(await initiatePayment(userId, param(req, "id"), body));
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

function raw(req: Request): string {
  const buffered = (req as Request & { rawBody?: Buffer }).rawBody;
  if (buffered) return buffered.toString("utf8");
  // A caller that did not pass through the JSON body reader: replay what Express parsed.
  return JSON.stringify(req.body ?? {});
}
