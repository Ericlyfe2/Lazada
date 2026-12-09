import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/db/prisma.js";
import { redis } from "../src/db/redis.js";
import { classifyAttempt, classifyOutput, type ExpectedPayment, type ObservedOutput } from "../src/modules/flashcoin/classify.js";
import { scanOnce, toOutput, type ScanCursor, type ScanStore } from "../src/modules/flashcoin/scanner.js";
import { FlashNodeError } from "../src/modules/flashcoin/errors.js";
import type { AllowedMethod, FlashRpc } from "../src/modules/flashcoin/rpc.js";
import { prismaScanStore } from "../src/modules/flashcoin/service.js";

/**
 * SIMULATED. The classifier is pure logic and the scanner talks to a scripted fake node. These tests prove the
 * rules (what is credited, held for a person, or reversed) and the recovery behaviour. They do not prove how a
 * real Flashcoin node answers; that needs a real node (see docs/flashcoin-mainnet-report-2026-12-09.md).
 */

const ADDR = "UaddressIssuedForThisAttempt111111";
const t0 = new Date("2026-12-09T10:00:00Z");
const exp: ExpectedPayment = { address: ADDR, amountAtomic: 12_500_000_000n, quoteExpiresAt: new Date("2026-12-09T10:15:00Z"), requiredConfirmations: 6, attemptClosed: false };
const txid = (n: number) => n.toString(16).padStart(64, "0");
const out = (over: Partial<ObservedOutput> = {}): ObservedOutput => ({ txid: txid(1), vout: 0, address: ADDR, amountAtomic: exp.amountAtomic, confirmations: 6, blockHash: "bb".repeat(32), firstSeenAt: t0, ...over });

describe("SIMULATED: payment classification", () => {
  it("credits only an exact, on-time, correctly addressed payment with enough confirmations", () => {
    expect(classifyOutput(out(), exp)).toMatchObject({ state: "CONFIRMED", action: "CREDIT", amountMatch: "EXACT" });
  });
  it("walks DETECTED -> UNCONFIRMED -> CONFIRMING -> CONFIRMED and never credits early", () => {
    expect(classifyOutput(out({ confirmations: 0 }), exp, null)).toMatchObject({ state: "DETECTED", action: "WAIT" });
    expect(classifyOutput(out({ confirmations: 0 }), exp, "DETECTED")).toMatchObject({ state: "UNCONFIRMED", action: "WAIT" });
    for (const c of [1, 3, 5]) expect(classifyOutput(out({ confirmations: c }), exp)).toMatchObject({ state: "CONFIRMING", action: "WAIT" });
    expect(classifyOutput(out({ confirmations: 6 }), exp).action).toBe("CREDIT");
  });
  it("never auto-credits an underpayment or an overpayment, even fully confirmed", () => {
    const under = classifyOutput(out({ amountAtomic: exp.amountAtomic - 1n }), exp);
    expect(under).toMatchObject({ state: "UNDER_REVIEW", action: "REVIEW", amountMatch: "UNDER" });
    expect(classifyOutput(out({ amountAtomic: exp.amountAtomic + 1n }), exp)).toMatchObject({ state: "UNDER_REVIEW", action: "REVIEW", amountMatch: "OVER" });
  });
  it("sends a payment first seen after the quote expired, or against a closed attempt, to a person", () => {
    expect(classifyOutput(out({ firstSeenAt: new Date("2026-12-09T10:15:01Z") }), exp)).toMatchObject({ state: "UNDER_REVIEW", action: "REVIEW" });
    expect(classifyOutput(out(), { ...exp, attemptClosed: true })).toMatchObject({ state: "UNDER_REVIEW", action: "REVIEW" });
    // a late payment that is still in the mempool waits; it is not ignored
    expect(classifyOutput(out({ confirmations: 0, firstSeenAt: new Date("2026-12-09T11:00:00Z") }), exp).action).toBe("WAIT");
  });
  it("never accepts the wrong address, and never trusts the amount of such an output", () => {
    expect(classifyOutput(out({ address: "UsomeoneElsesAddress" }), exp)).toMatchObject({ state: "REJECTED", action: "IGNORE", amountMatch: null });
  });
  it("holds a coinbase output until the chain's 100-block maturity", () => {
    expect(classifyOutput(out({ generated: true, confirmations: 50 }), exp)).toMatchObject({ state: "CONFIRMING", action: "WAIT" });
    expect(classifyOutput(out({ generated: true, confirmations: 100 }), exp).action).toBe("CREDIT");
  });
  it("reverses a payment that was CONFIRMED and then lost its confirmations (reorg), or became conflicted", () => {
    expect(classifyOutput(out({ confirmations: 2 }), exp, "CONFIRMED")).toMatchObject({ state: "ORPHANED", action: "REVERSE" });
    expect(classifyOutput(out({ confirmations: -1 }), exp, "CONFIRMED")).toMatchObject({ state: "ORPHANED", action: "REVERSE" });
    expect(classifyOutput(out({ confirmations: -1 }), exp, null)).toMatchObject({ state: "ORPHANED", action: "WAIT" });
  });
  it("credits one clean output once; a second payment to the same address sends both to review", () => {
    const one = classifyAttempt([out()], exp);
    expect(one.creditKey).toBe(`${txid(1)}:0`);
    const two = classifyAttempt([out(), out({ txid: txid(2) })], exp);
    expect(two.creditKey).toBeNull();
    expect(two.summary).toBe("REVIEW");
    expect([...two.perOutput.values()].every((c) => c.state === "UNDER_REVIEW")).toBe(true);
  });
  it("amounts are compared as integers, so a 1e-10 FLASH difference is seen", () => {
    expect(classifyOutput(out({ amountAtomic: 12_500_000_001n }), exp).amountMatch).toBe("OVER");
    expect(classifyOutput(out({ amountAtomic: 12_499_999_999n }), exp).amountMatch).toBe("UNDER");
  });
});

/* ---------- scripted fake node for the scanner ---------- */
interface WalletRow { category: string; address: string; vout: number; txid: string; amount: string; confirmations: number; blockhash?: string; timereceived: number }
class FakeChain {
  best: string[] = ["g"]; // block hashes by height
  rows: WalletRow[] = [];
  removed: { txid: string }[] = [];
  calls: { method: string; params: unknown[] }[] = [];
  onBest = (h: string): boolean => this.best.includes(h);
  rpc: FlashRpc = {
    call: async <T>(method: AllowedMethod, params: unknown[] = []): Promise<T> => {
      this.calls.push({ method, params });
      if (method === "getblockheader") {
        const h = String(params[0]);
        if (h === "unknown") throw new FlashNodeError("RPC_ERROR", "Block not found", -5);
        return { confirmations: this.onBest(h) ? this.best.length - this.best.indexOf(h) : -1 } as T;
      }
      if (method === "listsinceblock") return { transactions: this.rows, removed: this.removed, lastblock: this.best[Math.max(0, this.best.length - 10)] } as T;
      throw new FlashNodeError("UNSUPPORTED", method);
    },
  };
}
class MemStore implements ScanStore {
  cursor: ScanCursor = { lastBlockHash: null, lastHeight: null };
  outputs = new Map<string, ObservedOutput>();
  removedTx = new Set<string>();
  commits = 0;
  failNext = false;
  async loadCursor() { return { ...this.cursor }; }
  async commit(a: Parameters<ScanStore["commit"]>[0]) {
    if (this.failNext) { this.failNext = false; throw new Error("db down"); }
    this.commits += 1;
    for (const o of a.outputs) this.outputs.set(`${o.txid}:${o.vout}`, o); // unique on txid+vout: replays overwrite, never duplicate
    for (const r of a.removed) this.removedTx.add(r.txid);
    this.cursor = a.cursor;
  }
}
const row = (n: number, over: Partial<WalletRow> = {}): WalletRow => ({ category: "receive", address: ADDR, vout: 0, txid: txid(n), amount: "1.2500000000", confirmations: 1, blockhash: "g", timereceived: 1_800_000_000, ...over });

describe("SIMULATED: incoming-payment scanner", () => {
  it("reads receives with exact amounts and ignores sends", async () => {
    const chain = new FakeChain();
    chain.rows = [row(1), row(2, { category: "send", amount: "-1.0000000000" })];
    const store = new MemStore();
    const res = await scanOnce(chain.rpc, store, t0);
    expect(res.outputs).toBe(1);
    expect(store.outputs.get(`${txid(1)}:0`)?.amountAtomic).toBe(12_500_000_000n);
  });
  it("is idempotent: scanning the same wallet state twice records each output once", async () => {
    const chain = new FakeChain();
    chain.rows = [row(1), row(2)];
    const store = new MemStore();
    await scanOnce(chain.rpc, store, t0);
    await scanOnce(chain.rpc, store, t0);
    expect(store.outputs.size).toBe(2);
  });
  it("recovers missed blocks: a scan that failed to store leaves the cursor where it was, so the next run re-reads", async () => {
    const chain = new FakeChain();
    chain.best = Array.from({ length: 30 }, (_, i) => `b${i}`);
    chain.rows = [row(1)];
    const store = new MemStore();
    store.failNext = true;
    await expect(scanOnce(chain.rpc, store, t0)).rejects.toThrow("db down");
    expect(store.cursor.lastBlockHash).toBeNull(); // nothing moved
    chain.rows = [row(1), row(2)]; // a block arrived meanwhile
    await scanOnce(chain.rpc, store, t0);
    expect([...store.outputs.keys()].sort()).toEqual([`${txid(1)}:0`, `${txid(2)}:0`]);
    expect(store.cursor.lastBlockHash).toBe("b20"); // trails the tip so a short reorg is re-read next time
    const second = chain.calls.filter((c) => c.method === "listsinceblock").at(-1);
    expect(second?.params[1]).toBe(10);
  });
  it("starts again from the beginning when the saved block was reorganised away, or is unknown to the node", async () => {
    const chain = new FakeChain();
    chain.rows = [row(1)];
    const store = new MemStore();
    store.cursor = { lastBlockHash: "orphaned-block", lastHeight: 5 };
    const a = await scanOnce(chain.rpc, store, t0);
    expect(a.rewound).toBe(true);
    expect(chain.calls.find((c) => c.method === "listsinceblock")?.params[0]).toBe("");
    store.cursor = { lastBlockHash: "unknown", lastHeight: 5 };
    expect((await scanOnce(chain.rpc, store, t0)).rewound).toBe(true);
  });
  it("reports transactions the node says were removed by a reorg", async () => {
    const chain = new FakeChain();
    chain.removed = [{ txid: txid(9) }];
    const store = new MemStore();
    const res = await scanOnce(chain.rpc, store, t0);
    expect(res.removed).toBe(1);
    expect(store.removedTx.has(txid(9))).toBe(true);
  });
  it("treats malformed node data as a node failure and moves nothing", async () => {
    for (const bad of [row(1, { txid: "nothex" }), row(1, { amount: "1.5e3" }), row(1, { vout: -1 }), { ...row(1), confirmations: "many" } as unknown as WalletRow]) {
      const chain = new FakeChain();
      chain.rows = [bad];
      const store = new MemStore();
      await expect(scanOnce(chain.rpc, store, t0)).rejects.toMatchObject({ kind: "MALFORMED" });
      expect(store.commits).toBe(0);
    }
    expect(() => toOutput(row(1, { amount: 1.5 as unknown as string }), t0)).toThrow(FlashNodeError);
  });
});

/* ---------- the real database store (needs Postgres, like the rest of this suite) ---------- */
const net = `test-${Date.now()}`;
describe("flashcoin_outputs store (real database, simulated node data)", () => {
  const ids = [txid(0xa1), txid(0xa2)];
  beforeAll(async () => void (await prisma.flashcoinOutput.deleteMany({ where: { txid: { in: ids } } })));
  afterAll(async () => {
    await prisma.flashcoinOutput.deleteMany({ where: { txid: { in: ids } } });
    await prisma.$disconnect();
    redis.disconnect();
  });

  it("upserts on (txid, vout): the same output is never stored twice and is updated in place", async () => {
    const o = (conf: number): ObservedOutput => ({ txid: ids[0]!, vout: 0, address: ADDR, amountAtomic: 12_500_000_000n, confirmations: conf, blockHash: conf > 0 ? "cc".repeat(32) : null, firstSeenAt: t0 });
    await prismaScanStore.commit({ outputs: [o(0)], removed: [], cursor: { lastBlockHash: "cc".repeat(32), lastHeight: 7 }, now: t0 });
    await prismaScanStore.commit({ outputs: [o(3)], removed: [], cursor: { lastBlockHash: "dd".repeat(32), lastHeight: 9 }, now: t0 });
    const rows = await prisma.flashcoinOutput.findMany({ where: { txid: ids[0]! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ confirmations: 3, amountAtomic: "12500000000" });
    expect((await prismaScanStore.loadCursor()).lastBlockHash).toBe("dd".repeat(32));
  });
  it("marks a removed (reorganised) transaction ORPHANED", async () => {
    await prismaScanStore.commit({ outputs: [], removed: [{ txid: ids[0]! }], cursor: { lastBlockHash: null, lastHeight: null }, now: t0 });
    expect((await prisma.flashcoinOutput.findFirstOrThrow({ where: { txid: ids[0]! } })).state).toBe("ORPHANED");
  });
  it("rolls the whole scan back if any write fails: no partial rows, cursor unchanged", async () => {
    const before = await prismaScanStore.loadCursor();
    const bad = { txid: ids[1]!, vout: 0, address: ADDR, amountAtomic: 1n, confirmations: 1, blockHash: null, firstSeenAt: new Date("invalid") } as ObservedOutput;
    await expect(prismaScanStore.commit({ outputs: [bad], removed: [], cursor: { lastBlockHash: "ee".repeat(32), lastHeight: 99 }, now: t0 })).rejects.toThrow();
    expect(await prisma.flashcoinOutput.count({ where: { txid: ids[1]! } })).toBe(0);
    expect(await prismaScanStore.loadCursor()).toEqual(before);
    void net;
  });
});
