import { Router } from "express";
import { param, requireUser } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { claimVoucher, vouchersFor } from "./service.js";

export const vouchersRouter = Router();

vouchersRouter.get("/vouchers", async (req, res) => {
  res.setHeader("Cache-Control", "no-store"); // it is about this customer, and what is left changes
  res.json({ items: await vouchersFor(req.userId, req.currency) });
});

vouchersRouter.post("/vouchers/:id/claim", rateLimit(30, 60_000), async (req, res) => {
  const userId = requireUser(req);
  const id = param(req, "id");
  await claimVoucher(userId, id);
  res.json((await vouchersFor(userId, req.currency)).find((v) => v.id === id));
});
