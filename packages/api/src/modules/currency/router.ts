import { Router } from "express";
import { BASE_CURRENCY, CURRENCY_CODES, DISPLAY_CURRENCIES, EXPONENT, SYMBOL, formatRate } from "@lazaada/shared";
import { env } from "../../config/env.js";
import { resolveContext } from "./service.js";

export const currencyRouter = Router();

currencyRouter.get("/currencies", async (_req, res) => {
  const codes = CURRENCY_CODES.filter((c) => DISPLAY_CURRENCIES.includes(c) && env.SUPPORTED_CURRENCIES.includes(c));
  const ctxs = await Promise.all(codes.map(resolveContext));
  res.json({
    base: BASE_CURRENCY,
    currencies: ctxs.map((c) => ({
      code: c.code,
      symbol: SYMBOL[c.code],
      exponent: EXPONENT[c.code],
      rate: formatRate(c.rateScaled),
      rateAsOf: c.fetchedAt.toISOString(),
    })),
  });
});

currencyRouter.get("/fx/rates", async (_req, res) => {
  const ctxs = await Promise.all(DISPLAY_CURRENCIES.map(resolveContext));
  res.json({
    base: BASE_CURRENCY,
    rates: Object.fromEntries(ctxs.map((c) => [c.code, formatRate(c.rateScaled)])),
    fetchedAt: ctxs.filter((c) => c.code !== BASE_CURRENCY).map((c) => c.fetchedAt.toISOString()).sort()[0] ?? null,
    stale: ctxs.some((c) => c.stale),
  });
});
