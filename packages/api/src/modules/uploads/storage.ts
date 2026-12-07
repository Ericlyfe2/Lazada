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
