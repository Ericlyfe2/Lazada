import { randomUUID } from "node:crypto";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";

const EXTENSION = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;

/** One set of names or the other, never a mix: some hosts set AWS_ variables of their own. */
function settings() {
  const [endpoint, accessKeyId, secretAccessKey, region] = env.S3_ENDPOINT
    ? [env.S3_ENDPOINT, env.S3_ACCESS_KEY_ID, env.S3_SECRET_ACCESS_KEY, env.S3_REGION]
    : [env.AWS_ENDPOINT_URL_S3, env.AWS_ACCESS_KEY_ID, env.AWS_SECRET_ACCESS_KEY, env.AWS_REGION];
  if (!endpoint || !accessKeyId || !secretAccessKey) return null;
  return { endpoint, region: region ?? "us-east-1", credentials: { accessKeyId, secretAccessKey } };
}

/** A five-minute link the browser can PUT one photo to. The bytes never pass through the API. */
export async function presignPhotoUpload(sellerId: string, file: { contentType: keyof typeof EXTENSION; size: number }) {
  const config = settings();
  if (!config) throw new AppError(503, "STORAGE_DISABLED", "Photo uploads are not set up yet; paste a photo link instead");
  // Neon needs path-style addresses; no automatic checksum, which a browser upload could not match.
  const s3 = new S3Client({ ...config, forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED" });
  const key = `products/${sellerId}/${randomUUID()}.${EXTENSION[file.contentType]}`;
  const cacheControl = "public, max-age=31536000, immutable"; // every upload gets a new key
  const command = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: key,
    ContentType: file.contentType,
    ContentLength: file.size,
    CacheControl: cacheControl,
  });
  const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 300, signableHeaders: new Set(["content-type", "content-length", "cache-control"]) });
  return {
    uploadUrl,
    publicUrl: `${config.endpoint.replace(/\/$/, "")}/${env.S3_BUCKET}/${key}`,
    headers: { "Content-Type": file.contentType, "Cache-Control": cacheControl },
  };
}

/** True when the bucket credentials are present, so server-side copies (supplier images) can be stored. */
export function storageConfigured(): boolean {
  if (objectStoreOverride !== null) return true;
  if (process.env["VITEST"]) return false; // tests never reach the real bucket, whatever credentials the machine has
  return settings() !== null;
}

export interface ObjectStore { put(key: string, body: Buffer, contentType: string): Promise<string> }
let objectStoreOverride: ObjectStore | null = null;
/** Test hook only: stands in for the bucket. Ignored outside the test environment. */
export function setObjectStoreForTests(store: ObjectStore | null): void {
  if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) return;
  objectStoreOverride = store;
}

/** Stores bytes the server itself fetched and checked, and returns the public URL. Keys are content hashes, so a repeat is harmless. */
export async function storePublicObject(key: string, body: Buffer, contentType: string): Promise<string> {
  if (objectStoreOverride) return objectStoreOverride.put(key, body, contentType);
  const config = process.env["VITEST"] ? null : settings();
  if (!config) throw new AppError(503, "STORAGE_DISABLED", "Object storage is not set up, so images cannot be copied");
  const s3 = new S3Client({ ...config, forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED" });
  await s3.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: body, ContentType: contentType, ContentLength: body.length, CacheControl: "public, max-age=31536000, immutable" }));
  return `${config.endpoint.replace(/\/$/, "")}/${env.S3_BUCKET}/${key}`;
}
