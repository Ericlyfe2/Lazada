import express, { Router } from "express";
import { IMAGE_SEARCH_MAX_BYTES, type ImageSearchPayload } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { cardInclude, ON_SALE, toCard } from "../products/mapper.js";
import { likeness, openPicture, vectorsOf } from "./model.js";
import { index, indexPhotos } from "./photoIndex.js";

export const imageSearchRouter = Router();

/**
 * How alike two photos must be to count. Measured on the shop's own photos: pictures of unlike things score below 0.35, a
 * customer's photo of the same thing in a busy room above 0.44.
 */
const ALIKE = 0.4;
/** When something matches very well, what matches far less well is left out. */
const BEHIND_BEST = 0.3;
const SHOWN = 24;
const AT_ONCE = 4; // each search keeps a processor busy for about half a second
let running = 0;

/** The photo is looked at in memory and dropped with the request: it is not stored, logged or sent anywhere. */
imageSearchRouter.post("/search/image", rateLimit(20, 60_000), express.raw({ type: "application/octet-stream", limit: IMAGE_SEARCH_MAX_BYTES + 1024 * 1024 }), async (req, res) => {
  const file: unknown = req.body;
  if (!Buffer.isBuffer(file) || file.length === 0) throw new AppError(415, "UPLOAD_CONTENT_TYPE", "Send the picture as the request body with Content-Type application/octet-stream");
  if (file.length > IMAGE_SEARCH_MAX_BYTES) throw new AppError(413, "IMAGE_TOO_LARGE", "That picture is too large. Use one under 4 MB.");
  if (running >= AT_ONCE) throw new AppError(503, "BUSY", "Many people are searching with photos right now. Try again in a moment.");
  running += 1;
  try {
    const picture = await openPicture(file);
    await indexPhotos({ limit: 3, budgetMs: 1_200 }); // a product added since the last scheduled run
    const [entries, looks] = [await index(), await vectorsOf(picture, "whole and middle")];
    if (entries.length === 0) throw new AppError(503, "IMAGE_INDEX_EMPTY", "The product photos are still being prepared for image search. Try again later.");

    const scored = entries.map((e) => ({ url: e.url, score: Math.max(...looks.map((v) => likeness(v, e.vector))) }));
    const least = Math.max(ALIKE, Math.max(...scored.map((s) => s.score)) - BEHIND_BEST);
    const byUrl = new Map(scored.filter((s) => s.score >= least).map((s) => [s.url, s.score]));

    // a listing is as alike as its most alike photo; listings that share a photo stay separate
    const best = new Map<string, number>();
    for (const i of await prisma.productImage.findMany({ where: { url: { in: [...byUrl.keys()] }, product: ON_SALE }, select: { productId: true, url: true } })) {
      best.set(i.productId, Math.max(best.get(i.productId) ?? 0, byUrl.get(i.url)!));
    }
    const ids = [...best].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, SHOWN).map(([id]) => id);
    const rows = new Map((await prisma.product.findMany({ where: { id: { in: ids }, ...ON_SALE }, include: cardInclude })).map((p) => [p.id, p]));
    const payload: ImageSearchPayload = {
      items: ids.flatMap((id) => { const p = rows.get(id); return p ? [toCard(p, req.currency)] : []; }),
      compared: entries.length,
      rateStale: req.currency.stale,
    };
    res.json(payload);
  } finally {
    running -= 1;
  }
});
