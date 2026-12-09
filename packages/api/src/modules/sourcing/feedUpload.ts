import { AppError } from "../../lib/errors.js";
import { prisma } from "../../db/prisma.js";
import { parseFeed, type FeedFormat } from "./adapters/feed.js";
import { logEvent } from "./events.js";

/**
 * A feed file an admin uploads for a feed supplier (CSV, JSON or XML), for Ghanaian wholesalers who have no feed
 * URL. It is validated with exactly the same parser as a fetched feed, and only the latest file is kept: every sync
 * re-reads it, so it behaves like a feed that only changes when someone uploads a new file.
 *
 * Vercel functions accept at most about 4.5 MB of request body, so the limit is 4 MB. A bigger catalogue should be
 * served from a URL (fetched feeds allow 8 MB) or split into several files by category.
 */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const FEED_FORMATS: FeedFormat[] = ["csv", "json", "xml"];

const FEED_INTEGRATIONS = new Set(["CSV_FEED", "JSON_FEED", "XML_FEED"]);

export interface UploadMeta { filename: string; format: FeedFormat; sizeBytes: number; products: number; createdAt: Date }

/** Strips any path and odd characters from a file name that came from a browser. */
export function cleanFilename(raw: string | undefined): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  const safe = base.replace(/[^\w.\- ()]/g, "_").slice(0, 120).trim();
  return safe || "feed";
}

export function guessFormat(filename: string, given: string | undefined): FeedFormat | null {
  const f = (given ?? filename.split(".").pop() ?? "").toLowerCase();
  return (FEED_FORMATS as string[]).includes(f) ? (f as FeedFormat) : null;
}

export async function saveFeedUpload(supplierId: string, input: { filename: string; format: FeedFormat; body: Buffer; adminId?: string | null }): Promise<UploadMeta> {
  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true, name: true, integration: true } });
  if (!supplier) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  if (!FEED_INTEGRATIONS.has(supplier.integration)) throw new AppError(409, "NOT_A_FEED_SUPPLIER", "Only CSV, JSON and XML feed suppliers take an uploaded file");
  if (input.body.length === 0) throw new AppError(400, "UPLOAD_EMPTY", "The file is empty");
  if (input.body.length > MAX_UPLOAD_BYTES) throw new AppError(413, "UPLOAD_TOO_LARGE", "The file is larger than 4 MB. Host it at a feed URL instead, or split it into several files.");
  if (input.body.includes(0)) throw new AppError(400, "UPLOAD_NOT_TEXT", "That does not look like a text feed file");
  const text = input.body.toString("utf8");
  const items = parseFeed(input.format, text); // throws a clear 400 if it is not valid
  if (items.length === 0) throw new AppError(422, "UPLOAD_NO_PRODUCTS", "The file has no products");
  const row = await prisma.supplierFeedUpload.upsert({
    where: { supplierId },
    create: { supplierId, filename: input.filename, format: input.format, sizeBytes: input.body.length, products: items.length, content: new Uint8Array(input.body), uploadedBy: input.adminId ?? null },
    update: { filename: input.filename, format: input.format, sizeBytes: input.body.length, products: items.length, content: new Uint8Array(input.body), uploadedBy: input.adminId ?? null, createdAt: new Date() },
  });
  await logEvent({ level: "INFO", kind: "FEED_UPLOADED", message: `${supplier.name}: uploaded ${input.filename} (${items.length} product(s), ${input.format.toUpperCase()}, ${Math.ceil(input.body.length / 1024)} KB)`, supplierId });
  return { filename: row.filename, format: row.format as FeedFormat, sizeBytes: row.sizeBytes, products: row.products, createdAt: row.createdAt };
}

export async function getFeedUploadMeta(supplierId: string): Promise<UploadMeta | null> {
  const u = await prisma.supplierFeedUpload.findUnique({ where: { supplierId }, select: { filename: true, format: true, sizeBytes: true, products: true, createdAt: true } });
  return u ? { ...u, format: u.format as FeedFormat } : null;
}

export async function removeFeedUpload(supplierId: string): Promise<void> {
  const r = await prisma.supplierFeedUpload.deleteMany({ where: { supplierId } });
  if (r.count === 0) throw new AppError(404, "NOT_FOUND", "No uploaded file for this supplier");
  await logEvent({ level: "INFO", kind: "FEED_UPLOAD_REMOVED", message: "Uploaded feed file removed", supplierId });
}
