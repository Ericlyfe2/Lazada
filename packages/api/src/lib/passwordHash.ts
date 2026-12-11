import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const KEYLEN = 32;

/** scrypt with a random salt, stored as "scrypt$<salt>$<hash>" (both base64). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await scrypt(password, salt, KEYLEN)).toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [kind, salt, hash] = (stored ?? "").split("$");
  // With nothing stored we still do the same work, so a missing account costs the same time as a wrong password.
  const expected = kind === "scrypt" && salt && hash ? Buffer.from(hash, "base64") : Buffer.alloc(KEYLEN);
  const actual = await scrypt(password, kind === "scrypt" && salt ? Buffer.from(salt, "base64") : Buffer.alloc(16), KEYLEN);
  return kind === "scrypt" && expected.length === actual.length && timingSafeEqual(expected, actual);
}
