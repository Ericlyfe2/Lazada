/**
 * Crypto payment details shown to buyers. These are PUBLIC: a receiving address is meant to be shared so
 * people can pay. No private key or seed phrase is ever stored or displayed here.
 *
 * The real checkout will read the active address from server config; this constant backs the standalone
 * /pay/usdt page and is the single place to change the wallet until that wiring lands.
 */

/** Merchant USDT receiving address on the Tron network (TRC-20). Validated: Tron mainnet, checksum OK. */
export const USDT_TRC20_ADDRESS = "TYdySf8ZkKZixJxKBsxunkujVpLrbjuGut";

export const USDT_NETWORK_LABEL = "USDT · TRC-20 (Tron network)";

/** What the buyer must get right, spelled out so funds are never sent on the wrong chain. */
export const USDT_WARNINGS = [
  "Send only USDT on the Tron (TRC-20) network to this address.",
  "Sending any other coin, or USDT on another network (ERC-20, BEP-20), will lose the funds.",
  "After paying, keep your transaction ID (TxID) — it confirms your order.",
] as const;
