import { FLASH_FACTS, type FlashcoinVerificationReport, type FlashRequirement } from "@lazaada/shared";
import type { NodeHealth } from "../../flashcoin/health.js";
import type { FlashConfig } from "../config.js";
import { ProviderError, type ProviderClient, type ProviderResult } from "./types.js";

/**
 * Flashcoin (FLASH) — the ORIGINAL UTXO network (`flash-coin/flash-fullnode`, Flashcoin Core).
 *
 * This is deliberately NOT an EVM/ERC-20/BEP-20 "FLASH" token. Paying an on-chain address requires:
 *   - a synchronised node on the original network,
 *   - a deposit address whose key Lazaada controls,
 *   - a trustworthy GHS price source,
 *   - a reorg/confirmation policy.
 *
 * None of that can be verified from this environment, so the gate fails and `/payments/methods`
 * reports Flashcoin as unavailable with the exact missing pieces. Nothing here invents a network
 * stat, address, quote or transaction id.
 */

export interface FlashGateResult {
  enabled: boolean;
  report: FlashcoinVerificationReport;
}

function requirement(id: string, requirement: string, status: FlashRequirement_Status, evidence: string): FlashRequirement {
  return { id, requirement, status, evidence };
}
type FlashRequirement_Status = FlashRequirement["status"];

/**
 * `health` is the latest REAL node/network check (see modules/flashcoin/health.ts), or null when none has run.
 * Checks 2 to 5 take their status only from it. An operator flag can add a requirement but can never replace evidence.
 */
/** A check older than this no longer describes the node, so the gate treats it as if none had run. */
export const HEALTH_MAX_AGE_MS = 30 * 60_000;

export function flashcoinGate(cfg: FlashConfig, live: boolean, now = new Date(), latest: NodeHealth | null = null): FlashGateResult {
  const age = latest ? now.getTime() - new Date(latest.checkedAt).getTime() : null;
  const stale = age !== null && age > HEALTH_MAX_AGE_MS;
  const health = latest && !stale ? latest : null;
  const addressLooksValid = cfg.address.length >= 26 && cfg.address.length <= 64 && /^[A-Za-z0-9]+$/.test(cfg.address);

  const f = FLASH_FACTS;
  const noCheck = stale ? `The last node health check is ${Math.round((age ?? 0) / 60_000)} minutes old, which is too old to rely on. Run a fresh one.` : "No node health check has run yet. Run one from this panel (it reads the real node and the real network) or from the server with `pnpm --filter @lazaada/api flashcoin:check`.";
  const notBuilt = (what: string): string =>
    `Implemented (modules/flashcoin) and covered by SIMULATED tests only: ${what}. It is not accepted until it has been run against a real synchronised node, which does not exist yet. Simulated tests are not evidence about the real network.`;

  const requirements: FlashRequirement[] = [
    requirement(
      "asset",
      "1. The exact original FLASH asset",
      "PASS",
      `Identified from source: github.com/${f.repository} (${f.licence}, a Litecoin Core 0.13.x derivative, release ${f.release.tag} on ${f.release.publishedAt}). It is a UTXO coin with its own chain, not an ERC-20, BEP-20 or Solana token. Genesis ${f.mainnet.genesisHash}, P2P port ${f.mainnet.p2pPort}, message start ${f.mainnet.messageStart}, address version byte ${f.mainnet.pubkeyAddressPrefix}. Read from src/config.h and src/chainparams.cpp.`,
    ),
    requirement(
      "network",
      "2. The authentic blockchain network",
      health === null ? "BLOCKED" : health.verdicts.network.status === "PASS" && cfg.attested ? "PASS" : health.verdicts.network.status === "PASS" ? "BLOCKED" : health.verdicts.network.status,
      health === null
        ? noCheck
        : health.verdicts.network.status === "PASS" && !cfg.attested
          ? `${health.verdicts.network.evidence} The operator sign-off FLASH_ASSET_ATTESTATION=original-flash-coin-utxo is still missing.`
          : health.verdicts.network.evidence,
    ),
    requirement("connection", "3. A verifiable current network connection", health?.verdicts.connection.status ?? "BLOCKED", health?.verdicts.connection.evidence ?? noCheck),
    requirement("node", "4. A working, synchronised node (or an independently verified data source)", health?.verdicts.node.status ?? "BLOCKED", health?.verdicts.node.evidence ?? noCheck),
    requirement("address", "5. Receiving addresses whose keys Lazaada controls", health?.verdicts.address.status ?? "BLOCKED", health?.verdicts.address.evidence ?? (addressLooksValid ? "FLASH_ADDRESS is set, but no node wallet has confirmed it holds the key." : "FLASH_ADDRESS is not set. " + noCheck)),
    requirement("detect", "6. Detect incoming transactions", "BLOCKED", notBuilt("the incoming-transaction watcher")),
    requirement("details", "7. Retrieve transaction details", "BLOCKED", notBuilt("the transaction lookup")),
    requirement(
      "confirmations",
      "8. Establish the confirmation count",
      "BLOCKED",
      `${cfg.requiredConfirmations} confirmation(s) would be required (coinbase maturity on this chain is ${f.mainnet.coinbaseMaturity}, blocks about ${f.mainnet.blockSpacingSeconds} seconds apart). ${notBuilt("the confirmation reader")}`,
    ),
    requirement("states", "9. Tell confirmed, unconfirmed, rejected and orphaned transactions apart", "BLOCKED", notBuilt("the transaction state classifier")),
    requirement("arrival", "10. Prove the funds reached the intended address", "BLOCKED", notBuilt("the output-to-address check")),
    requirement(
      "precision",
      "11. The smallest unit and exact decimal precision",
      "PASS",
      `One FLASH is ${f.unitsPerFlash.toString()} base units (ten decimal places; COIN in src/config.h), with a maximum supply of ${f.maxMoneyFlash.toString()} FLASH. Exact integer arithmetic for this, rounding amounts up so a customer never underpays, is in packages/shared/src/flashcoin.ts with unit tests.`,
    ),
    requirement(
      "fee",
      "12. Current transaction fee calculation",
      "BLOCKED",
      "Fee limits exist in the source (maximum 0.1 FLASH per transaction, warning above 0.01 FLASH per kB) but the fee the live network needs can only be read from a live node.",
    ),
    requirement(
      "price",
      "13. A reliable way to value FLASH against GHS",
      "BLOCKED",
      cfg.priceSourceUrl.length > 0
        ? "FLASH_PRICE_SOURCE_URL is set, but a URL is not evidence of a trustworthy price or real liquidity. Passes only after a person completes the risk review (FLASH_RISK_REVIEW=completed)."
        : "FLASH_PRICE_SOURCE_URL is not set, and no exchange or market for FLASH has been verified. A CoinGecko search for \"flashcoin\" on 2026-12-09 returned no matching coin, so there is no public price to quote against. No price is invented.",
    ),
    requirement(
      "treasury",
      "14. A realistic way to hold or convert received FLASH",
      cfg.reviewed ? "PASS" : "BLOCKED",
      cfg.reviewed
        ? "A person signed off the risk review (FLASH_RISK_REVIEW=completed)."
        : "No custody or conversion plan exists. A person must document how received FLASH is stored and sold, then set FLASH_RISK_REVIEW=completed.",
    ),
    requirement("reorg", "15. A documented method for chain reorganisations", "BLOCKED", `Policy: wait for ${cfg.requiredConfirmations} confirmation(s) and move a payment that loses them to review (the state machine already has REORGED). ${notBuilt("the reorg detector")}`),
    requirement(
      "maintain",
      "16. Evidence the integration can be maintained and monitored",
      "BLOCKED",
      `Developer activity is low: ${f.repository} has one release (${f.release.tag}, ${f.release.publishedAt}); its default branch's last commit is ${f.lastCommits.fullnode}; insight-flash-api ${f.lastCommits.insightApi}; flashcore-node ${f.lastCommits.flashcoreNode}. GitHub lists no security advisories for these repositories (checked 2026-12-09), but none being published for software this old is not evidence that it is safe. The admin screen shows node health only once a node exists.`,
    ),
    requirement(
      "flag",
      "Feature flag",
      cfg.featureFlag ? "PASS" : "BLOCKED",
      cfg.featureFlag ? "FLASHCOIN_PAYMENTS_ENABLED is true." : "FLASHCOIN_PAYMENTS_ENABLED is not true.",
    ),
    requirement(
      "live",
      "Payments master switch",
      live ? "PASS" : "BLOCKED",
      live ? "PAYMENTS_LIVE is true." : "PAYMENTS_LIVE is not true.",
    ),
  ];

  const enabled = requirements.every((r) => r.status === "PASS");
  const failed = requirements.filter((r) => r.status !== "PASS");
  const summary = enabled
    ? "All Flashcoin checks pass; the original UTXO network is configured and payments may be offered."
    : `Flashcoin is disabled. ${failed.length} check(s) do not pass: ${failed.map((r) => r.id).join(", ")}.`;

  return {
    enabled,
    report: {
      asset: "Flashcoin (FLASH) — original UTXO network",
      repository: "flash-coin/flash-fullnode",
      network: cfg.network,
      enabled,
      summary,
      checkedAt: now.toISOString(),
      requirements,
    },
  };
}

/**
 * Present only so the registry has a uniform shape. It refuses every call: the gate above never
 * passes in this environment, and a real node-backed client must be written and reviewed only once
 * the original network, address control and price source have been independently verified.
 */
export function createFlashClient(): ProviderClient {
  const refuse = (): never => {
    throw new ProviderError("FLASH_UNVERIFIED", "Flashcoin payments are disabled until the verification gate passes");
  };
  return {
    provider: "FLASH",
    requestToPay(): Promise<ProviderResult> {
      return Promise.reject(refuse());
    },
    status(): Promise<ProviderResult> {
      return Promise.reject(refuse());
    },
  };
}
