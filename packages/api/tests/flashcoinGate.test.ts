import { describe, expect, it } from "vitest";
import { flashcoinGate } from "../src/modules/payments/providers/flash.js";
import type { FlashConfig } from "../src/modules/payments/config.js";
import type { NodeHealth } from "../src/modules/flashcoin/health.js";

/**
 * The Flashcoin go/no-go gate. Every line of it is pure data: nothing here talks to a network, a node or a price
 * feed, and nothing here claims a Flashcoin payment works.
 */
const nothing: FlashConfig = { featureFlag: false, baseUrl: "", address: "", priceSourceUrl: "", network: "flashcoin-mainnet", requiredConfirmations: 6, attested: false, reviewed: false };
const everythingConfigured: FlashConfig = {
  featureFlag: true,
  baseUrl: "https://node.example.test",
  address: "UexampleAddressThatLooksLongEnough1234",
  priceSourceUrl: "https://price.example.test",
  network: "flashcoin-mainnet",
  requiredConfirmations: 6,
  attested: true,
  reviewed: true,
};

describe("Flashcoin verification gate", () => {
  it("lists the sixteen requirements from the brief, in order, each with evidence", () => {
    const { report } = flashcoinGate(nothing, false);
    const numbered = report.requirements.filter((r) => /^\d+\. /.test(r.requirement));
    expect(numbered.map((r) => Number(r.requirement.split(".")[0]))).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    for (const r of report.requirements) {
      expect(r.evidence.length, r.id).toBeGreaterThan(20);
      expect(["PASS", "FAIL", "BLOCKED"]).toContain(r.status);
    }
  });

  it("is disabled with nothing configured, and says which checks remain", () => {
    const { enabled, report } = flashcoinGate(nothing, false);
    expect(enabled).toBe(false);
    expect(report.enabled).toBe(false);
    expect(report.summary).toMatch(/^Flashcoin is disabled\. \d+ check\(s\) do not pass:/);
    expect(report.summary).toContain("network");
    expect(report.summary).toContain("live");
  });

  it("passes only what has real evidence: the asset identity and the unit precision", () => {
    const { report } = flashcoinGate(nothing, false);
    const passed = report.requirements.filter((r) => r.status === "PASS").map((r) => r.id);
    expect(passed).toEqual(["asset", "precision"]);
    const asset = report.requirements.find((r) => r.id === "asset");
    expect(asset?.evidence).toContain("aa0cf4f5ce0a3c550ce5674c1e808c417cf5077b4e95bda1d6fbaeaf4258972b");
    expect(asset?.evidence).toContain("not an ERC-20");
    expect(report.requirements.find((r) => r.id === "precision")?.evidence).toContain("10000000000 base units");
  });

  it("does not turn on even when every setting is filled in, because the receiving code is not built or tested", () => {
    const { enabled, report } = flashcoinGate(everythingConfigured, true);
    expect(enabled).toBe(false);
    const stillBlocked = report.requirements.filter((r) => r.status !== "PASS").map((r) => r.id);
    for (const id of ["connection", "node", "address", "detect", "details", "confirmations", "states", "arrival", "fee", "price", "reorg", "maintain"]) {
      expect(stillBlocked, id).toContain(id);
    }
    // a settings flag can never stand in for the connection, the detection or the reorg handling
    expect(report.requirements.find((r) => r.id === "detect")?.evidence).toMatch(/SIMULATED tests only/);
  });

  it("never reports a fabricated address, quote, transaction id or confirmation count", () => {
    const text = JSON.stringify(flashcoinGate(everythingConfigured, true).report);
    expect(text).not.toMatch(/txid|tx id|transaction id: [0-9a-f]{16}/i);
    expect(text).not.toContain(everythingConfigured.address); // the configured address is never echoed back in the report
  });

  describe("with a real node health check (SIMULATED health data)", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    const pass = { status: "PASS" as const, evidence: "read from a simulated node" };
    const healthy = (over: Partial<NodeHealth["verdicts"]> = {}, at = now): NodeHealth => ({
      checkedAt: at.toISOString(), durationMs: 5, nodeReached: true,
      rpc: { configured: true, missing: [], ok: true },
      p2p: { tried: 1, handshakes: 1, refused: 0, timedOut: 0, wrongNetwork: 0, dnsOk: 1, dnsTotal: 1, reportedHeights: [], userAgents: [] },
      sync: { state: "SYNCED", independentSources: 3, independentMaxHeight: 1000, heightGap: 0 },
      address: { configured: true, formatValid: true, nodeSaysMine: true },
      verdicts: { network: pass, connection: pass, node: pass, address: pass, ...over },
    });
    const ids = (h: NodeHealth | null, cfg = everythingConfigured) => flashcoinGate(cfg, true, now, h).report.requirements.filter((r) => r.status === "PASS").map((r) => r.id);

    it("lets checks 2 to 5 pass from evidence, and still stays closed because 6 to 10 and 15 are not proven on a real node", () => {
      const g = flashcoinGate(everythingConfigured, true, now, healthy());
      expect(ids(healthy())).toEqual(expect.arrayContaining(["network", "connection", "node", "address"]));
      expect(g.enabled).toBe(false);
      for (const id of ["detect", "details", "confirmations", "states", "arrival", "reorg"]) expect(g.report.requirements.find((r) => r.id === id)?.status, id).toBe("BLOCKED");
    });
    it("needs the operator sign-off in addition to the node evidence, never instead of it", () => {
      expect(ids(healthy(), { ...everythingConfigured, attested: false })).not.toContain("network");
      expect(ids(null)).not.toContain("network"); // attested=true but no evidence
    });
    it("shows a failed check as FAIL and a stale check as no evidence", () => {
      const bad = healthy({ network: { status: "FAIL", evidence: "different chain" } });
      expect(flashcoinGate(everythingConfigured, true, now, bad).report.requirements.find((r) => r.id === "network")?.status).toBe("FAIL");
      const old = healthy({}, new Date(now.getTime() - 31 * 60_000));
      expect(ids(old)).not.toContain("connection");
      expect(flashcoinGate(everythingConfigured, true, now, old).report.requirements.find((r) => r.id === "connection")?.evidence).toMatch(/too old/);
    });
  });
});
