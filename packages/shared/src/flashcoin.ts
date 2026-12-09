/**
 * Facts about the ORIGINAL Flashcoin network, read from the public source of `flash-coin/flash-fullnode`
 * (branch master, files `src/config.h`, `src/chainparams.cpp`, `src/consensus/consensus.h`) on 2026-12-09.
 *
 * These are what the SOFTWARE says. They have not been compared with a running node, because none was reachable
 * from where the audit was done. Nothing here is a payment, a price or a transaction.
 */
export const FLASH_FACTS = {
  repository: "flash-coin/flash-fullnode",
  licence: "MIT",
  /** The code is a Litecoin Core 0.13.x derivative; the repository's only release is 0.13.3.2. */
  release: { tag: "0.13.3.2", publishedAt: "2019-05-16" },
  /** Latest commits on the default branch, from the GitHub API. */
  lastCommits: { fullnode: "2019-11-22", insightApi: "2019-06-27", flashcoreNode: "2020-03-11" },
  mainnet: {
    genesisHash: "aa0cf4f5ce0a3c550ce5674c1e808c417cf5077b4e95bda1d6fbaeaf4258972b",
    merkleRoot: "a1e405ddcb5dacf2953ad79660992ce5c88d8bb2dbdeecb3b9eb523cd43ce5c0",
    genesisTime: 1453930200,
    messageStart: "fbc0b6db",
    p2pPort: 7107,
    /** Address version byte for pay-to-pubkey-hash and pay-to-script-hash on mainnet. */
    pubkeyAddressPrefix: 68,
    scriptAddressPrefix: 130,
    secretKeyPrefix: 196,
    blockSpacingSeconds: 150,
    halvingInterval: 840_000,
    coinbaseMaturity: 100,
  },
  testnet: {
    genesisHash: "04c3466b5bccc7094d34baa4ccf518bc505d6e4b56798c7885b89bc181d51038",
    p2pPort: 17107,
  },
  /** Base units in one FLASH: `COIN = 10000000000` in `src/config.h`, so ten decimal places. */
  unitsPerFlash: 10_000_000_000n,
  decimals: 10,
  /** `MAX_MONEY = 900000000 * FLASH`. */
  maxMoneyFlash: 900_000_000n,
} as const;

const UNITS = FLASH_FACTS.unitsPerFlash;
const RATE_SCALE = 100_000_000n; // GHS-per-FLASH rates are carried as integers scaled by 1e8, like every other rate here

/** `"12.5"` -> base units. Refuses more than ten decimals, a sign, an exponent or an amount above MAX_MONEY. */
export function parseFlash(text: string): bigint | null {
  const m = /^(\d{1,9})(?:\.(\d{1,10}))?$/.exec(text.trim());
  if (!m) return null;
  const whole = BigInt(m[1] ?? "0");
  const frac = BigInt((m[2] ?? "").padEnd(FLASH_FACTS.decimals, "0") || "0");
  const total = whole * UNITS + frac;
  return total <= FLASH_FACTS.maxMoneyFlash * UNITS ? total : null;
}

/** Base units -> `"12.5000000000"` with all ten decimals, so a displayed amount is the exact amount. */
export function formatFlash(atomic: bigint): string {
  const negative = atomic < 0n;
  const abs = negative ? -atomic : atomic;
  const whole = abs / UNITS;
  const frac = (abs % UNITS).toString().padStart(FLASH_FACTS.decimals, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

/**
 * How much FLASH covers a GHS amount at a given rate. `ghsPerFlashScaled` is GHS per 1 FLASH times 1e8.
 * The result is rounded UP to the next base unit, so the customer is never asked for less than the order is worth.
 * Returns null for a rate that is not a positive integer or for an amount that is not positive.
 */
export function ghsToFlashAtomic(amountMinor: bigint, ghsPerFlashScaled: bigint): bigint | null {
  if (amountMinor <= 0n || ghsPerFlashScaled <= 0n) return null;
  // GHS = minor / 100; FLASH = GHS / (rate / 1e8); atomic = FLASH * 1e10
  const numerator = amountMinor * RATE_SCALE * UNITS;
  const denominator = 100n * ghsPerFlashScaled;
  const atomic = (numerator + denominator - 1n) / denominator;
  return atomic <= FLASH_FACTS.maxMoneyFlash * UNITS ? atomic : null;
}

/** The inverse, rounded DOWN: what a received FLASH amount is worth in pesewas at that rate. */
export function flashAtomicToGhsMinor(atomic: bigint, ghsPerFlashScaled: bigint): bigint | null {
  if (atomic < 0n || ghsPerFlashScaled <= 0n) return null;
  return (atomic * 100n * ghsPerFlashScaled) / (RATE_SCALE * UNITS);
}
