import { describe, expect, it } from "vitest";
import {
  canTransition,
  isTerminalAttempt,
  maskGhanaPhone,
  normaliseGhanaPhone,
  phoneForProvider,
  PROVIDER_PHONE_RULES,
} from "./payments.js";

describe("payment attempt state machine", () => {
  it("allows the documented forward moves", () => {
    expect(canTransition("CREATED", "PENDING")).toBe(true);
    expect(canTransition("REQUIRES_ACTION", "PENDING")).toBe(true);
    expect(canTransition("PENDING", "SUCCEEDED")).toBe(true);
    expect(canTransition("PENDING", "EXPIRED")).toBe(true);
    expect(canTransition("PENDING", "UNDER_REVIEW")).toBe(true);
    expect(canTransition("UNDER_REVIEW", "SUCCEEDED")).toBe(true);
    expect(canTransition("SUCCEEDED", "UNDER_REVIEW")).toBe(true);
  });

  it("refuses moves that would lose money or hide a failure", () => {
    expect(canTransition("SUCCEEDED", "PENDING")).toBe(false);
    expect(canTransition("FAILED", "SUCCEEDED")).toBe(false);
    expect(canTransition("CANCELLED", "PENDING")).toBe(false);
    expect(canTransition("EXPIRED", "SUCCEEDED")).toBe(false);
    expect(canTransition("REORGED", "PENDING")).toBe(false);
    expect(canTransition("CREATED", "SUCCEEDED")).toBe(false);
  });

  it("treats failure-like states as terminal but lets a success be reviewed", () => {
    expect(isTerminalAttempt("FAILED")).toBe(true);
    expect(isTerminalAttempt("CANCELLED")).toBe(true);
    expect(isTerminalAttempt("EXPIRED")).toBe(true);
    expect(isTerminalAttempt("REORGED")).toBe(true);
    expect(isTerminalAttempt("SUCCEEDED")).toBe(false);
    expect(isTerminalAttempt("PENDING")).toBe(false);
    expect(isTerminalAttempt("UNDER_REVIEW")).toBe(false);
  });
});

describe("Ghana wallet numbers", () => {
  it("normalises the accepted local and international shapes", () => {
    expect(normaliseGhanaPhone("024 000 0000")).toBe("233240000000");
    expect(normaliseGhanaPhone("0240000000")).toBe("233240000000");
    expect(normaliseGhanaPhone("+233 24 000 0000")).toBe("233240000000");
    expect(normaliseGhanaPhone("233240000000")).toBe("233240000000");
    expect(normaliseGhanaPhone("024-000-0000")).toBe("233240000000");
  });

  it("rejects short codes and other countries", () => {
    expect(normaliseGhanaPhone("100")).toBeNull();
    expect(normaliseGhanaPhone("+1 555 010 0000")).toBeNull();
    expect(normaliseGhanaPhone("")).toBeNull();
  });

  it("checks the number against the provider's live prefixes", () => {
    expect(phoneForProvider("0240000000", "MTN_MOMO")).toBe("233240000000");
    expect(phoneForProvider("0590000000", "MTN_MOMO")).toBe("233590000000");
    expect(phoneForProvider("0200000000", "TELECEL_CASH")).toBe("233200000000");
    expect(phoneForProvider("0500000000", "TELECEL_CASH")).toBe("233500000000");
  });

  it("refuses a number that belongs to another network", () => {
    expect(phoneForProvider("0200000000", "MTN_MOMO")).toBeNull();
    expect(phoneForProvider("0240000000", "TELECEL_CASH")).toBeNull();
    expect(phoneForProvider("0270000000", "MTN_MOMO")).toBeNull();
    // Flashcoin uses an address, not a wallet number.
    expect(phoneForProvider("0240000000", "FLASH")).toBeNull();
  });

  it("masks the subscriber digits and never returns the full number", () => {
    const masked = maskGhanaPhone("233240000000");
    expect(masked).toBe("024 ••• 00");
    expect(masked).not.toContain("4000000");
    expect(maskGhanaPhone("not-a-number")).toBe("•••");
  });

  it("documents an exact rule for every wallet provider", () => {
    expect(Object.keys(PROVIDER_PHONE_RULES).sort()).toEqual(["MTN_MOMO", "TELECEL_CASH"]);
  });
});
