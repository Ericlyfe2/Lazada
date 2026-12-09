import { createHash } from "node:crypto";
import { FLASH_FACTS } from "@lazaada/shared";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const sha256 = (b: Buffer): Buffer => createHash("sha256").update(b).digest();

function base58Decode(text: string): Buffer | null {
  let n = 0n;
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const hex = n === 0n ? "" : n.toString(16).padStart(2, "0");
  const body = Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex");
  let zeros = 0;
  for (const ch of text) {
    if (ch !== "1") break;
    zeros += 1;
  }
  return Buffer.concat([Buffer.alloc(zeros), body]);
}

export function base58Encode(bytes: Buffer): string {
  let n = BigInt(`0x${bytes.toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

export type FlashAddressKind = "pubkey" | "script";

export interface FlashAddressCheck {
  valid: boolean;
  kind?: FlashAddressKind;
  /** Why it is not valid (never echoes the address). */
  reason?: string;
}

/**
 * Checks a MAINNET Flashcoin address the way the node does: Base58, a 4-byte double-SHA256 checksum, a
 * 20-byte hash, and the version byte from `src/config.h` (68 = pay-to-pubkey-hash, 130 = pay-to-script-hash).
 * A Bitcoin or Litecoin address has a different version byte and is refused. This proves the address is
 * well formed for this network; it does NOT prove Lazaada holds the key (the node wallet's `ismine` does).
 */
export function checkFlashAddress(address: string): FlashAddressCheck {
  if (typeof address !== "string" || address.length < 26 || address.length > 36) return { valid: false, reason: "wrong length" };
  const raw = base58Decode(address);
  if (!raw) return { valid: false, reason: "not Base58" };
  if (raw.length !== 25) return { valid: false, reason: "wrong payload size" };
  const payload = raw.subarray(0, 21);
  const checksum = raw.subarray(21);
  const expected = sha256(sha256(payload)).subarray(0, 4);
  if (!checksum.equals(expected)) return { valid: false, reason: "bad checksum" };
  const version = payload[0];
  if (version === FLASH_FACTS.mainnet.pubkeyAddressPrefix) return { valid: true, kind: "pubkey" };
  if (version === FLASH_FACTS.mainnet.scriptAddressPrefix) return { valid: true, kind: "script" };
  return { valid: false, reason: `version byte ${String(version)} is not a Flashcoin mainnet address` };
}

/** Test helper and tooling: builds a checksummed address from a version byte and a 20-byte hash. */
export function encodeAddress(version: number, hash160: Buffer): string {
  const payload = Buffer.concat([Buffer.from([version]), hash160]);
  const checksum = sha256(sha256(payload)).subarray(0, 4);
  return base58Encode(Buffer.concat([payload, checksum]));
}
