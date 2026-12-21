import type { Response } from "express";
import { ATTACHMENT_MAX_BYTES } from "@lazaada/shared";
import { prisma } from "../../db/prisma.js";
import { AppError } from "../../lib/errors.js";

/** The type a file really is, read from its first bytes. A name or a browser's claim is never trusted. */
export function sniff(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf" };

export function checkUpload(body: unknown, rawName: string | undefined): { name: string; contentType: string; data: Buffer } {
  if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(415, "UPLOAD_CONTENT_TYPE", "Send the file as the request body with Content-Type application/octet-stream");
  if (body.length > ATTACHMENT_MAX_BYTES) throw new AppError(413, "FILE_TOO_LARGE", "Files can be up to 3 MB");
  const contentType = sniff(body);
  if (!contentType) throw new AppError(415, "FILE_TYPE", "Send a photo (JPG, PNG, WebP or GIF) or a PDF");
  const base = (rawName ?? "").split(/[\\/]/).pop()?.replace(/[^\w.\- ()]/g, "_").replace(/\.[^.]*$/, "").slice(0, 80).trim() || "file";
  return { name: `${base}.${EXT[contentType]}`, contentType, data: body };
}

/** Streams an attachment to someone already checked to be part of its conversation. */
export async function sendAttachment(res: Response, ticketId: string, attachmentId: string): Promise<void> {
  const a = await prisma.supportAttachment.findFirst({ where: { id: attachmentId, ticketId } });
  if (!a) throw new AppError(404, "ATTACHMENT_NOT_FOUND", "File not found");
  res.set({
    "Content-Type": a.contentType,
    "Content-Length": String(a.size),
    "Content-Disposition": `${a.contentType.startsWith("image/") ? "inline" : "attachment"}; filename="${a.fileName}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
  });
  res.send(Buffer.from(a.data));
}
