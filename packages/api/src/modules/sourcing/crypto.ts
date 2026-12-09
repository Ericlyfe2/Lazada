import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { AppError } from "../../lib/errors.js";

/**
 * Supplier credentials are encrypted at rest with AES-256-GCM. The key comes from SUPPLIER_CREDENTIAL_KEY
 * (any long secret; it is hashed to 32 bytes). With no key set, credentials cannot be saved at all: storing them
 * in clear text is never the fallback. Nothing returned to a browser ever includes a secret, only a masked hint.
 */
function key(): Buffer {
  const secret = process.env["SUPPLIER_CREDENTIAL_KEY"];
  if (!secret || secret.length < 16) throw new AppError(503, "CREDENTIAL_KEY_MISSING", "SUPPLIER_CREDENTIAL_KEY is not configured, so supplier credentials cannot be stored");
  return createHash("sha256").update(secret).digest();
}

export const credentialsEnabled = (): boolean => (process.env["SUPPLIER_CREDENTIAL_KEY"] ?? "").length >= 16;

export function encryptCredentials(values: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(values), "utf8"), c.final()]);
  return `v1.${iv.toString("base64")}.${c.getAuthTag().toString("base64")}.${body.toString("base64")}`;
}

export function decryptCredentials(blob: string | null): Record<string, string> {
  if (!blob) return {};
  const [v, iv, tag, body] = blob.split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new AppError(500, "CREDENTIALS_CORRUPT", "Stored supplier credentials could not be read");
  try {
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8")) as Record<string, string>;
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(500, "CREDENTIALS_UNREADABLE", "Stored supplier credentials could not be decrypted (wrong key?)");
  }
}

/** "abcd1234wxyz" -> "••••wxyz". Never reveals more than the last four characters, and nothing for short secrets. */
export function maskSecret(s: string): string {
  return s.length < 12 ? "••••" : `••••${s.slice(-4)}`;
}
