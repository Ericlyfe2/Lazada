import { createHash, randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import net from "node:net";
import { FLASH_FACTS } from "@lazaada/shared";

/**
 * A real peer-to-peer check: open TCP to a node, send a `version` message with the Flashcoin network magic, and
 * read the peer's `version` reply. A reply with the right magic proves a live node of THIS network answered
 * (a web server, a different coin or a firewall that accepts and drops cannot produce it). The reply also carries
 * the peer's software string and the chain height it claims, which is independent of our own node.
 * Nothing is retried here: each peer gets one bounded attempt, and the caller decides when to run again.
 */

const MAGIC = Buffer.from(FLASH_FACTS.mainnet.messageStart, "hex");
const sha256d = (b: Buffer): Buffer => createHash("sha256").update(createHash("sha256").update(b).digest()).digest();

function frame(command: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(24);
  MAGIC.copy(head, 0);
  head.write(command, 4, "ascii");
  head.writeUInt32LE(payload.length, 16);
  sha256d(payload).copy(head, 20, 0, 4);
  return Buffer.concat([head, payload]);
}

function versionPayload(): Buffer {
  const fixed = Buffer.alloc(80); // version, services, time, two empty network addresses, nonce
  fixed.writeInt32LE(70015, 0);
  fixed.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000)), 12);
  randomBytes(8).copy(fixed, 72);
  const agent = Buffer.from("/lazaada-health:1/");
  return Buffer.concat([fixed, Buffer.from([agent.length]), agent, Buffer.alloc(4), Buffer.from([0])]);
}

export type PeerStatus = "HANDSHAKE" | "WRONG_NETWORK" | "REFUSED" | "TIMEOUT" | "CLOSED" | "ERROR";

export interface PeerResult {
  host: string;
  status: PeerStatus;
  ms: number;
  /** Only when status is HANDSHAKE. */
  protocolVersion?: number;
  userAgent?: string;
  startHeight?: number;
  detail?: string;
}

/** Parse a peer `version` payload. Returns null when it is too short or inconsistent. */
export function parseVersionPayload(p: Buffer): { protocolVersion: number; userAgent: string; startHeight: number } | null {
  if (p.length < 82) return null;
  const agentLen = p[80] ?? 0;
  if (agentLen >= 253 || p.length < 81 + agentLen + 4) return null;
  return {
    protocolVersion: p.readInt32LE(0),
    userAgent: p.subarray(81, 81 + agentLen).toString("utf8").replace(/[^\x20-\x7e]/g, "?"),
    startHeight: p.readInt32LE(81 + agentLen),
  };
}

export function probePeer(host: string, port: number = FLASH_FACTS.mainnet.p2pPort, timeoutMs = 6000): Promise<PeerResult> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false;
    let connected = false;
    let buf = Buffer.alloc(0);
    const socket = net.connect({ host, port });
    const finish = (r: Omit<PeerResult, "host" | "ms">): void => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ host, ms: Date.now() - t0, ...r });
    };
    socket.setTimeout(timeoutMs, () => finish({ status: "TIMEOUT", detail: connected ? "connected, no reply" : "no answer to the connection attempt" }));
    socket.on("error", (e: NodeJS.ErrnoException) => finish({ status: e.code === "ECONNREFUSED" ? "REFUSED" : "ERROR", detail: e.code ?? "error" }));
    socket.on("close", () => finish({ status: "CLOSED", detail: connected ? "closed by peer" : "closed" }));
    socket.on("connect", () => {
      connected = true;
      socket.write(frame("version", versionPayload()));
    });
    socket.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 24) return;
      if (!buf.subarray(0, 4).equals(MAGIC)) return finish({ status: "WRONG_NETWORK", detail: "reply does not start with the Flashcoin network magic" });
      const command = buf.subarray(4, 16).toString("ascii").replace(/\0+$/, "");
      const len = buf.readUInt32LE(16);
      if (len > 4096) return finish({ status: "ERROR", detail: "unexpected message size" });
      if (command !== "version") return; // wait for the version message
      if (buf.length < 24 + len) return;
      const payload = buf.subarray(24, 24 + len);
      if (!sha256d(payload).subarray(0, 4).equals(buf.subarray(20, 24))) return finish({ status: "ERROR", detail: "bad message checksum" });
      const v = parseVersionPayload(payload);
      if (!v) return finish({ status: "ERROR", detail: "malformed version message" });
      finish({ status: "HANDSHAKE", ...v });
    });
  });
}

export interface SeedProbe {
  /** Distinct addresses tried (hard-coded IPs plus what the DNS seeds returned). */
  tried: number;
  dnsSeeds: { name: string; ok: boolean; addresses: string[]; error?: string }[];
  results: PeerResult[];
  handshakes: PeerResult[];
  counts: Record<PeerStatus, number>;
}

export interface SeedProbeOptions {
  seeds?: readonly string[];
  dnsSeeds?: readonly string[];
  port?: number;
  timeoutMs?: number;
  /** Cap on how many addresses are tried in one run (a bounded sample, so a run cannot fan out). */
  maxPeers?: number;
  probe?: typeof probePeer;
  resolve?: (name: string) => Promise<string[]>;
}

function shuffled<T>(items: readonly T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = randomBytes(1)[0]! % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** One bounded pass over the configured seeds and DNS seeds. No retries, no loops. */
export async function probeSeeds(opts: SeedProbeOptions = {}): Promise<SeedProbe> {
  const resolve = opts.resolve ?? ((n: string) => dns.resolve4(n));
  const probe = opts.probe ?? probePeer;
  const port = opts.port ?? FLASH_FACTS.mainnet.p2pPort;
  const timeoutMs = opts.timeoutMs ?? 6000;
  const dnsNames = opts.dnsSeeds ?? FLASH_FACTS.mainnet.dnsSeeds;

  const dnsSeeds = await Promise.all(
    dnsNames.map(async (name) => {
      try {
        const addresses = await Promise.race([
          resolve(name),
          new Promise<string[]>((_, rej) => setTimeout(() => rej(new Error("DNS timeout")), timeoutMs)),
        ]);
        return { name, ok: addresses.length > 0, addresses };
      } catch (e) {
        return { name, ok: false, addresses: [] as string[], error: (e as NodeJS.ErrnoException).code ?? (e as Error).message };
      }
    }),
  );

  const all = [...new Set([...(opts.seeds ?? FLASH_FACTS.mainnet.seedIps), ...dnsSeeds.flatMap((d) => d.addresses)])];
  const sample = shuffled(all).slice(0, opts.maxPeers ?? 16);
  const results = await Promise.all(sample.map((h) => probe(h, port, timeoutMs)));
  const counts: Record<PeerStatus, number> = { HANDSHAKE: 0, WRONG_NETWORK: 0, REFUSED: 0, TIMEOUT: 0, CLOSED: 0, ERROR: 0 };
  for (const r of results) counts[r.status] += 1;
  return { tried: sample.length, dnsSeeds, results, handshakes: results.filter((r) => r.status === "HANDSHAKE"), counts };
}
