import type { RequestHandler } from "express";
import { isCurrencyCode, BASE_CURRENCY, type CurrencyCode } from "@lazaada/shared";
import { AppError } from "../lib/errors.js";
import { prisma } from "../db/prisma.js";
import { resolveContext } from "../modules/currency/service.js";
import { env } from "../config/env.js";

export const currencyMiddleware: RequestHandler = async (req, res, next) => {
  const fromQuery = typeof req.query["currency"] === "string" ? req.query["currency"] : undefined;
  const raw = fromQuery ?? req.header("x-currency") ?? undefined;
  let code: CurrencyCode = BASE_CURRENCY;
  if (raw !== undefined) {
    const upper = raw.toUpperCase();
    if (!isCurrencyCode(upper) || !env.SUPPORTED_CURRENCIES.includes(upper)) {
      throw new AppError(400, "CURRENCY_UNSUPPORTED", `Unsupported currency: ${raw}`, {
        supported: env.SUPPORTED_CURRENCIES,
      });
    }
    code = upper;
  } else if (req.userId) {
    const user = await prisma.user.findUnique({ where: { id: req.userId }, select: { displayCurrency: true } });
    if (user) code = user.displayCurrency;
  }
  req.currency = await resolveContext(code);
  res.setHeader("Vary", "X-Currency");
  res.setHeader("X-Currency-Applied", req.currency.code);
  next();
};
