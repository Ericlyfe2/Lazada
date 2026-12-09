import { FLASH_FACTS } from "@lazaada/shared";
import { createRpc, type FlashRpc } from "./rpc.js";

/**
 * Flashcoin node settings, read from the environment on every call (so tests and operators can change them
 * without a restart-time frozen object). Missing or invalid settings are reported by NAME with a reason; values
 * (the RPC password above all) are never returned, logged or put in an error.
 */

export interface FlashNodeConfig {
  rpcUrl: string;
  rpcUser: string;
  rpcPassword: string;
  p2pPort: number;
  healthIntervalSeconds: number;
  rpcTimeoutMs: number;
}

export interface FlashNodeConfigResult {
  /** Present only when the RPC settings are complete AND safe. */
  config: FlashNodeConfig | null;
  missing: string[];
  /** Human-readable problems that do not include any value. */
  problems: string[];
  p2pPort: number;
  healthIntervalSeconds: number;
}

const text = (name: string): string => (process.env[name] ?? "").trim();

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]" || h.endsWith(".internal") || h.endsWith(".local") || h.endsWith(".railway.internal")) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export function flashNodeConfig(): FlashNodeConfigResult {
  const problems: string[] = [];
  const missing = ["FLASH_RPC_URL", "FLASH_RPC_USER", "FLASH_RPC_PASSWORD"].filter((n) => text(n) === "");

  const rawPort = text("FLASH_P2P_PORT");
  let p2pPort: number = FLASH_FACTS.mainnet.p2pPort;
  if (rawPort !== "") {
    const n = Number(rawPort);
    if (!Number.isInteger(n) || n < 1 || n > 65535) problems.push("FLASH_P2P_PORT is not a valid port number.");
    else if (n !== FLASH_FACTS.mainnet.p2pPort) problems.push(`FLASH_P2P_PORT is not ${FLASH_FACTS.mainnet.p2pPort}, the mainnet port in the node source (src/config.h). A node on another port is on another network, or is testnet (${FLASH_FACTS.testnet.p2pPort}).`);
    else p2pPort = n;
  }

  const rawInterval = text("FLASH_NODE_HEALTH_INTERVAL");
  let healthIntervalSeconds = 300;
  if (rawInterval !== "") {
    const n = Number(rawInterval);
    if (Number.isInteger(n) && n >= 30 && n <= 86_400) healthIntervalSeconds = n;
    else problems.push("FLASH_NODE_HEALTH_INTERVAL must be a whole number of seconds from 30 to 86400; 300 is used.");
  }

  const network = text("FLASH_NETWORK");
  if (network !== "" && network !== "flashcoin-mainnet") problems.push(`FLASH_NETWORK is "${network.slice(0, 40)}"; only "flashcoin-mainnet" is supported.`);

  let url: URL | null = null;
  if (text("FLASH_RPC_URL") !== "") {
    try {
      url = new URL(text("FLASH_RPC_URL"));
    } catch {
      problems.push("FLASH_RPC_URL is not a valid URL.");
    }
    if (url && url.protocol !== "https:" && !(url.protocol === "http:" && isPrivateHost(url.hostname))) {
      problems.push("FLASH_RPC_URL must be https, or http only to localhost or a private network: the RPC login would otherwise cross the internet in clear text.");
      url = null;
    }
    if (url && (url.username || url.password)) {
      problems.push("FLASH_RPC_URL must not contain a user name or password; use FLASH_RPC_USER and FLASH_RPC_PASSWORD.");
      url = null;
    }
  }

  const ok = missing.length === 0 && url !== null;
  return {
    config: ok && url ? { rpcUrl: url.toString(), rpcUser: text("FLASH_RPC_USER"), rpcPassword: text("FLASH_RPC_PASSWORD"), p2pPort, healthIntervalSeconds, rpcTimeoutMs: 10_000 } : null,
    missing,
    problems,
    p2pPort,
    healthIntervalSeconds,
  };
}

/** A client for the configured node, or null (with the reasons) when the settings are incomplete or unsafe. */
export function configuredRpc(): { rpc: FlashRpc | null; missing: string[]; problems: string[] } {
  const r = flashNodeConfig();
  if (!r.config) return { rpc: null, missing: r.missing, problems: r.problems };
  return { rpc: createRpc({ url: r.config.rpcUrl, user: r.config.rpcUser, password: r.config.rpcPassword, timeoutMs: r.config.rpcTimeoutMs }), missing: [], problems: r.problems };
}
