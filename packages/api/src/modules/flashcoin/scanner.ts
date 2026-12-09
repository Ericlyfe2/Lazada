import { FlashNodeError } from "./errors.js";
import { asObject, asString, moneyToAtomic, type FlashRpc } from "./rpc.js";
import type { ObservedOutput } from "./classify.js";

/**
 * Incoming-payment scanner. It asks the node's own wallet (`listsinceblock`) for every receive since a saved
 * cursor, so Lazaada addresses are found without a separate explorer, a missed block is recovered by the next
 * run (the cursor only moves after a run finished and was stored), and the `removed` list reports transactions
 * dropped by a reorg. It is polling-based, not push-based, so a restart or a missed notification loses nothing.
 */

export interface ScanCursor {
  /** Hash of the last block fully processed; null = from the genesis block. */
  lastBlockHash: string | null;
  lastHeight: number | null;
}

export interface ScanStore {
  loadCursor(): Promise<ScanCursor>;
  /** Apply a scan in ONE transaction: upsert outputs (unique on txid+vout), mark removed ones, move the cursor. */
  commit(args: { outputs: ObservedOutput[]; removed: { txid: string }[]; cursor: ScanCursor; now: Date }): Promise<void>;
}

export interface ScanResult {
  outputs: number;
  removed: number;
  cursor: ScanCursor;
  /** True when the saved cursor block is no longer on the best chain and the scan restarted from an earlier block. */
  rewound: boolean;
}

/** Wallet confirmation target for the cursor: re-read this many recent blocks every run, so a short reorg cannot slip past. */
export const RESCAN_DEPTH = 10;

interface WalletTx {
  category?: unknown;
  address?: unknown;
  vout?: unknown;
  txid?: unknown;
  amount?: unknown;
  confirmations?: unknown;
  blockhash?: unknown;
  generated?: unknown;
  time?: unknown;
  timereceived?: unknown;
}

export function toOutput(raw: unknown, now: Date): ObservedOutput | null {
  const t = asObject(raw, "wallet transaction") as WalletTx;
  if (t.category !== "receive" && t.category !== "generate" && t.category !== "immature") return null;
  const txid = asString(t.txid, "txid");
  if (!/^[0-9a-f]{64}$/.test(txid)) throw new FlashNodeError("MALFORMED", "txid is not 64 hex characters");
  if (typeof t.vout !== "number" || !Number.isInteger(t.vout) || t.vout < 0) throw new FlashNodeError("MALFORMED", "vout is not a non-negative integer");
  if (typeof t.confirmations !== "number" || !Number.isInteger(t.confirmations)) throw new FlashNodeError("MALFORMED", "confirmations is not an integer");
  const received = typeof t.timereceived === "number" ? new Date(t.timereceived * 1000) : now;
  return {
    txid,
    vout: t.vout,
    address: asString(t.address, "address"),
    amountAtomic: moneyToAtomic(t.amount, "amount"),
    confirmations: t.confirmations,
    blockHash: typeof t.blockhash === "string" ? t.blockhash : null,
    firstSeenAt: received,
    generated: t.category !== "receive",
  };
}

export async function scanOnce(rpc: FlashRpc, store: ScanStore, now = new Date()): Promise<ScanResult> {
  let cursor = await store.loadCursor();
  let rewound = false;

  // Is the saved block still on the best chain? If not, the chain reorganised past it: go back and rescan.
  if (cursor.lastBlockHash) {
    try {
      const header = asObject(await rpc.call("getblockheader", [cursor.lastBlockHash]), "getblockheader");
      const confs = typeof header["confirmations"] === "number" ? header["confirmations"] : -1;
      if (confs < 0) {
        cursor = { lastBlockHash: null, lastHeight: null };
        rewound = true;
      }
    } catch (e) {
      if (e instanceof FlashNodeError && e.kind === "RPC_ERROR") {
        cursor = { lastBlockHash: null, lastHeight: null }; // the node has never heard of that block
        rewound = true;
      } else throw e;
    }
  }

  const res = asObject(await rpc.call("listsinceblock", [cursor.lastBlockHash ?? "", RESCAN_DEPTH]), "listsinceblock");
  const txs = res["transactions"];
  const removed = res["removed"];
  if (!Array.isArray(txs)) throw new FlashNodeError("MALFORMED", "listsinceblock.transactions is not a list");
  const outputs: ObservedOutput[] = [];
  for (const raw of txs) {
    const o = toOutput(raw, now);
    if (o) outputs.push(o);
  }
  const gone = Array.isArray(removed) ? removed.map((r) => ({ txid: asString(asObject(r, "removed tx")["txid"], "txid") })) : [];

  // The new cursor trails the tip by RESCAN_DEPTH blocks (via the node's own lastblock for that target).
  const lastBlock = asString(res["lastblock"], "lastblock");
  const newCursor: ScanCursor = { lastBlockHash: lastBlock, lastHeight: null };
  await store.commit({ outputs, removed: gone, cursor: newCursor, now });
  return { outputs: outputs.length, removed: gone.length, cursor: newCursor, rewound };
}
