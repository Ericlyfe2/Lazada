import { describe, expect, it } from "vitest";
import { flashcoinGate } from "../src/modules/payments/providers/flash.js";
import type { FlashConfig } from "../src/modules/payments/config.js";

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
    expect(report.requirements.find((r) => r.id === "detect")?.evidence).toMatch(/Not built or tested/);
  });

  it("never reports a fabricated address, quote, transaction id or confirmation count", () => {
    const text = JSON.stringify(flashcoinGate(everythingConfigured, true).report);
    expect(text).not.toMatch(/txid|tx id|transaction id: [0-9a-f]{16}/i);
    expect(text).not.toContain(everythingConfigured.address); // the configured address is never echoed back in the report
  });
});
