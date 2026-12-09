import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { configuredRpc, flashNodeConfig } from "./config.js";
import { runNodeHealth, type NodeHealth } from "./health.js";
import { scanOnce, type ScanCursor, type ScanResult, type ScanStore } from "./scanner.js";
import type { ObservedOutput } from "./classify.js";

const NETWORK = "flashcoin-mainnet";

/**
 * The newest health check this process knows about. The payment gate is synchronous, so it reads this. It is
 * empty on a cold start, and an empty cache means "no evidence", which keeps Flashcoin closed.
 */
let cache: NodeHealth | null = null;
export const cachedNodeHealth = (): NodeHealth | null => cache;
export const setCachedNodeHealth = (h: NodeHealth | null): void => {
  cache = h;
};

export type HealthTrigger = "SCHEDULED" | "ADMIN" | "CLI";

/** Runs a fresh check against the real node and the real network, and stores it. A failure to store never hides the result. */
export async function checkNodeHealth(trigger: HealthTrigger, address = process.env["FLASH_ADDRESS"] ?? ""): Promise<NodeHealth> {
  const { rpc, missing, problems } = configuredRpc();
  const cfg = flashNodeConfig();
  const health = await runNodeHealth({
    rpc,
    rpcMissing: missing.length > 0 ? missing : problems.length > 0 ? ["FLASH_RPC_URL (see problems)"] : [],
    address: address.trim(),
    // FLASH_P2P_PROBE=off skips the outbound peer probe (automated tests must not open sockets to the internet).
    seedOptions: process.env["FLASH_P2P_PROBE"] === "off" ? { port: cfg.p2pPort, seeds: [], dnsSeeds: [] } : { port: cfg.p2pPort },
  });
  cache = health;
  try {
    await prisma.flashcoinHealthCheck.create({ data: { trigger, nodeReached: health.nodeReached, result: health as unknown as Prisma.InputJsonObject } });
  } catch {
    // The check itself is still returned; the admin screen would show the previous stored one.
  }
  return health;
}

/** The most recent stored check, or null if none has ever run. Never fabricates one. */
export async function latestNodeHealth(): Promise<NodeHealth | null> {
  try {
    const row = await prisma.flashcoinHealthCheck.findFirst({ orderBy: { checkedAt: "desc" } });
    const h = row ? (row.result as unknown as NodeHealth) : null;
    if (h) cache = h;
    return h;
  } catch {
    return null;
  }
}

/** Prisma-backed scan store. One transaction per scan, so a half-applied scan can never move the cursor. */
export const prismaScanStore: ScanStore = {
  async loadCursor(): Promise<ScanCursor> {
    const row = await prisma.flashcoinScanCursor.findUnique({ where: { network: NETWORK } });
    return { lastBlockHash: row?.lastBlockHash ?? null, lastHeight: row?.lastHeight ?? null };
  },
  async commit({ outputs, removed, cursor, now }): Promise<void> {
    await prisma.$transaction(async (tx) => {
      for (const o of outputs) await upsertOutput(tx, o);
      for (const r of removed) {
        await tx.flashcoinOutput.updateMany({ where: { txid: r.txid }, data: { state: "ORPHANED", confirmations: 0, blockHash: null, reason: "Removed from the best chain by a reorganisation." } });
      }
      await tx.flashcoinScanCursor.upsert({
        where: { network: NETWORK },
        create: { network: NETWORK, lastBlockHash: cursor.lastBlockHash, lastHeight: cursor.lastHeight, updatedAt: now },
        update: { lastBlockHash: cursor.lastBlockHash, lastHeight: cursor.lastHeight, updatedAt: now },
      });
    });
  },
};

async function upsertOutput(tx: Prisma.TransactionClient, o: ObservedOutput): Promise<void> {
  const data = { address: o.address, amountAtomic: o.amountAtomic.toString(), confirmations: o.confirmations, blockHash: o.blockHash, generated: o.generated ?? false };
  await tx.flashcoinOutput.upsert({
    where: { txid_vout: { txid: o.txid, vout: o.vout } },
    create: { txid: o.txid, vout: o.vout, firstSeenAt: o.firstSeenAt, state: o.confirmations < 0 ? "ORPHANED" : o.confirmations === 0 ? "UNCONFIRMED" : "CONFIRMING", ...data },
    // first_seen_at and the txid/vout identity never change; an amount that differs for the same output would be a node bug, so it is overwritten only by the node's latest word.
    update: data,
  });
}

/** One scan against the configured node. Returns null when no node is configured (nothing to scan). */
export async function runScan(now = new Date()): Promise<ScanResult | null> {
  const { rpc } = configuredRpc();
  if (!rpc) return null;
  return scanOnce(rpc, prismaScanStore, now);
}
