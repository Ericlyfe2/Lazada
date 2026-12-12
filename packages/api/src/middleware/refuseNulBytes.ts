import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";

/**
 * Postgres cannot store a NUL character in text, so one typed into a search, a URL or a form field used to crash the
 * query and answer 500. Nobody types one on purpose, so it is turned away early with a plain 400.
 * Checked: the raw URL (`%00`) and the raw JSON body (a real NUL byte or the escape `\u0000`).
 */
export const refuseNulBytes: RequestHandler = (req, _res, next) => {
  const raw = (req as typeof req & { rawBody?: Buffer }).rawBody;
  if (/%00|\0/i.test(req.originalUrl) || (raw && (raw.includes(0) || raw.includes("\\u0000")))) {
    throw new AppError(400, "INVALID_CHARACTER", "That request contains a character that is not allowed");
  }
  next();
};
