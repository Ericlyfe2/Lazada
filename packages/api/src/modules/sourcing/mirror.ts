import { createHash } from "node:crypto";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { bumpFeedVersion } from "../../db/redis.js";
import { storageConfigured, storePublicObject } from "../uploads/storage.js";
import { logEvent } from "./events.js";
import { assertSafeImageUrl } from "./images.js";
import { safeFetch, type SafeFetchOptions } from "./ssrf.js";

/**
 * Copies supplier images into Lazaada's own storage so the shop does not depend on (or hotlink) a supplier's server.
 * Each image goes through the SSRF-guarded fetcher with a size cap, then its real type is read from the file's own
 * bytes (a supplier's Content-Type header is not trusted) and only JPEG, PNG and WebP are kept. The object is named
 * after the SHA-256 of its bytes, so the same picture is only ever stored once and a repeat copy changes nothing.
 * The original is stored as received. It must decode and be at least MIN_IMAGE_SIDE pixels a side (a broken file or a
 * tracking pixel is not a product photo), and a small WebP copy is made for product cards.
 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MIN_IMAGE_BYTES = 400;
export const MIN_IMAGE_SIDE = 200;
const MAX_IMAGE_PIXELS = 40_000_000;
const THUMB_PX = 360;

export function sniffImage(b: Buffer): { mime: string; ext: string } | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

export type MirrorFetch = Pick<SafeFetchOptions, "resolve" | "fetchImpl">;
let netOverride: MirrorFetch = {};
/** Test hook only: replaces DNS and fetch for the background copy job. Ignored outside the test environment. */
export function setMirrorNetForTests(net: MirrorFetch): void {
  if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) return;
  netOverride = net;
}

export interface MirroredImage { url: string; thumbUrl: string; width: number; height: number; hash: string; bytes: number }

async function inspect(body: Buffer): Promise<{ width: number; height: number; thumb: Buffer }> {
  try {
    const img = sharp(body, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" });
    const { width = 0, height = 0 } = await img.metadata();
    if (width < MIN_IMAGE_SIDE || height < MIN_IMAGE_SIDE) throw new AppError(422, "IMAGE_DIMENSIONS", `The picture is ${width}x${height}; at least ${MIN_IMAGE_SIDE}x${MIN_IMAGE_SIDE} is needed`);
    // decoding the whole picture for the thumbnail is also what catches a truncated file
    const thumb = await img.rotate().resize(THUMB_PX, THUMB_PX, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    return { width, height, thumb };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(422, "IMAGE_BROKEN", "The image could not be decoded");
  }
}

/** Fetches, checks and stores one image. Throws an AppError saying why it was refused. */
export async function mirrorImage(rawUrl: string, net: MirrorFetch = {}): Promise<MirroredImage> {
  const url = assertSafeImageUrl(rawUrl);
  if (!url) throw new AppError(422, "IMAGE_URL_REJECTED", "The image address is not a safe https image URL");
  const res = await safeFetch(url, { maxBytes: MAX_IMAGE_BYTES, timeoutMs: 15_000, headers: { accept: "image/jpeg,image/png,image/webp" }, ...net });
  if (res.status !== 200) throw new AppError(502, "IMAGE_FETCH_FAILED", `The image server answered HTTP ${res.status}`);
  if (res.body.length < MIN_IMAGE_BYTES) throw new AppError(422, "IMAGE_TOO_SMALL", "The image file is too small to be a real picture");
  const kind = sniffImage(res.body);
  if (!kind) throw new AppError(422, "IMAGE_TYPE", "The file is not a JPEG, PNG or WebP image");
  const seen = await inspect(res.body);
  const hash = createHash("sha256").update(res.body).digest("hex");
  const stored = await storePublicObject(`sourced/${hash.slice(0, 2)}/${hash}.${kind.ext}`, res.body, kind.mime);
  const thumbUrl = await storePublicObject(`sourced/thumb/${hash}.webp`, seen.thumb, "image/webp");
  return { url: stored, thumbUrl, width: seen.width, height: seen.height, hash, bytes: res.body.length };
}

export interface MirrorOutcome { copied: number; failed: number; skipped: number }

/**
 * Brings one imported product's pictures into our storage. A picture that cannot be copied keeps its original
 * address (the product is never left without an image) and is reported; the same file listed twice is kept once.
 */
export async function mirrorProductImages(supplierProductId: string, net: MirrorFetch = netOverride): Promise<MirrorOutcome> {
  const sp = await prisma.supplierProduct.findUnique({ where: { id: supplierProductId } });
  if (!sp?.productId) return { copied: 0, failed: 0, skipped: 0 };
  if (!storageConfigured()) throw new AppError(503, "STORAGE_DISABLED", "Object storage is not set up, so images cannot be copied");
  const rows = await prisma.productImage.findMany({ where: { productId: sp.productId }, orderBy: { sort: "asc" } });
  const map = { ...((sp.imageMap ?? {}) as Record<string, string>) };
  const ours = new Set(Object.values(map));
  const seen = new Set<string>();
  const out: MirrorOutcome = { copied: 0, failed: 0, skipped: 0 };
  for (const row of rows) {
    if (ours.has(row.url)) { seen.add(row.url); out.skipped += 1; continue; } // already one of ours
    const already = map[row.url];
    try {
      const m: { url: string; thumbUrl?: string; width?: number; height?: number } = already ? { url: already } : await mirrorImage(row.url, net);
      if (!already) map[row.url] = m.url;
      if (seen.has(m.url)) { await prisma.productImage.delete({ where: { id: row.id } }); out.skipped += 1; continue; } // the same picture listed twice
      seen.add(m.url);
      await prisma.productImage.update({ where: { id: row.id }, data: { url: m.url, ...(m.thumbUrl ? { thumbUrl: m.thumbUrl, width: m.width ?? null, height: m.height ?? null } : {}) } });
      out.copied += 1;
    } catch (e) {
      out.failed += 1;
      await logEvent({ level: "WARN", kind: "IMAGE_COPY_FAILED", message: `${sp.title}: ${e instanceof Error ? e.message : String(e)}`, supplierId: sp.supplierId, supplierProductId: sp.id, data: { url: row.url.slice(0, 200) } });
    }
  }
  // only a clean pass counts as checked, so a product with a failed picture is tried again on the next sweep
  await prisma.supplierProduct.update({ where: { id: sp.id }, data: { imageMap: map as Prisma.InputJsonValue, imagesCheckedAt: out.failed === 0 ? new Date() : null } });
  if (out.copied > 0) await bumpFeedVersion();
  return out;
}

/** Queues one picture-copying sweep for a supplier unless one is already waiting or running. Never throws. */
export async function requestImageMirror(supplierId: string): Promise<boolean> {
  try {
    if (!storageConfigured()) return false;
    const open = await prisma.supplierSyncJob.findFirst({ where: { supplierId, kind: "IMAGE_MIRROR", status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
    if (open) return false;
    await prisma.supplierSyncJob.create({ data: { supplierId, kind: "IMAGE_MIRROR", params: {} } });
    return true;
  } catch {
    return false; // copying pictures is never allowed to break an import
  }
}
