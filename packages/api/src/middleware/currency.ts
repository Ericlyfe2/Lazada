import type { RequestHandler } from "express";
import { isCurrencyCode, BASE_CURRENCY, DISPLAY_CURRENCIES, type CurrencyCode } from "@lazaada/shared";
import { AppError } from "../lib/errors.js";
import { prisma } from "../db/prisma.js";
import { resolveContext } from "../modules/currency/service.js";
import { env } from "../config/env.js";

/** A currency shoppers may be shown: offered by the platform and enabled in this deployment. */
const shown = (c: CurrencyCode): boolean => DISPLAY_CURRENCIES.includes(c) && env.SUPPORTED_CURRENCIES.includes(c);

export const currencyMiddleware: RequestHandler = async (req, res, next) => {
  const fromQuery = typeof req.query["currency"] === "string" ? req.query["currency"] : undefined;
  const raw = fromQuery ?? req.header("x-currency") ?? undefined;
  let code: CurrencyCode = BASE_CURRENCY;
  if (raw !== undefined) {
    const upper = raw.toUpperCase();
    // Nonsense is refused. A real currency code this shop no longer shows (an old browser tab still asking for cedis or
    // pounds) is answered in US dollars, so nothing breaks while that tab catches up.
    if (!isCurrencyCode(upper)) {
      throw new AppError(400, "CURRENCY_UNSUPPORTED", `Unsupported currency: ${raw}`, {
        supported: env.SUPPORTED_CURRENCIES,
      });
    }
    code = shown(upper) ? upper : BASE_CURRENCY;
  } else if (req.userId) {
    const user = await prisma.user.findUnique({ where: { id: req.userId }, select: { displayCurrency: true } });
    if (user && shown(user.displayCurrency)) code = user.displayCurrency;
  }
  req.currency = await resolveContext(code);
  res.setHeader("Vary", "X-Currency");
  res.setHeader("X-Currency-Applied", req.currency.code);
  next();
};
