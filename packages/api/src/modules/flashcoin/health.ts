import { FLASH_FACTS } from "@lazaada/shared";
import { checkFlashAddress } from "./address.js";
import { FlashNodeError } from "./errors.js";
import { asNumber, asObject, asString, type FlashRpc } from "./rpc.js";
import { probeSeeds, type SeedProbe, type SeedProbeOptions } from "./p2p.js";

/**
 * Real node health. Every field is read from the node or the network at the moment of the check, and a field
 * that could not be read is absent (never defaulted). Nothing here reads a flag an operator typed in.
 */

/** A block 150 s apart; an hour without a new block on a live chain is a stall (or we are behind). */
export const MAX_TIP_AGE_SECONDS = 3600;
/** How far our node's height may differ from what independent peers report. */
export const HEIGHT_TOLERANCE_BLOCKS = 5;

export type CheckVerdict = { status: "PASS" | "FAIL" | "BLOCKED"; evidence: string };

export interface NodeSnapshot {
  version: number;
  subversion: string;
  protocolVersion: number;
  connections: number;
  chain: string;
  blocks: number;
  headers: number;
  bestBlockHash: string;
  verificationProgress: number;
  tipTime: number | null;
  tipAgeSeconds: number | null;
  genesisHash: string;
  genesisMatches: boolean;
}

export interface PeerSummary {
  count: number;
  /** startingheight each peer reported when it connected: independent of this node's own opinion. */
  reportedHeights: number[];
  subversions: string[];
}

export interface NodeHealth {
  checkedAt: string;
  durationMs: number;
  rpc: { configured: boolean; missing: string[]; ok: boolean; errorKind?: string; message?: string };
  node?: NodeSnapshot;
  peers?: PeerSummary;
  p2p: { tried: number; handshakes: number; refused: number; timedOut: number; wrongNetwork: number; dnsOk: number; dnsTotal: number; reportedHeights: number[]; userAgents: string[] };
  sync: { state: "SYNCED" | "SYNCING" | "STALLED" | "UNKNOWN"; independentSources: number; independentMaxHeight: number | null; heightGap: number | null };
  address: { configured: boolean; formatValid: boolean; kind?: string; reason?: string; nodeSaysMine: boolean | null };
  verdicts: { network: CheckVerdict; connection: CheckVerdict; node: CheckVerdict; address: CheckVerdict };
  /** True once the node has answered; false means every node-derived field above is missing, not zero. */
  nodeReached: boolean;
}

export interface HealthInput {
  rpc: FlashRpc | null;
  rpcMissing: string[];
  address: string;
  seedOptions?: SeedProbeOptions;
  now?: () => Date;
  probe?: (opts?: SeedProbeOptions) => Promise<SeedProbe>;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? null;
};

async function readNode(rpc: FlashRpc, nowSec: number): Promise<{ node: NodeSnapshot; peers: PeerSummary }> {
  const info = asObject(await rpc.call("getblockchaininfo"), "getblockchaininfo");
  const net = asObject(await rpc.call("getnetworkinfo"), "getnetworkinfo");
  const genesis = asString(await rpc.call("getblockhash", [0]), "getblockhash(0)");
  const rawPeers = await rpc.call<unknown>("getpeerinfo");
  if (!Array.isArray(rawPeers)) throw new FlashNodeError("MALFORMED", "getpeerinfo is not a list");
  const bestBlockHash = asString(info["bestblockhash"], "bestblockhash");
  let tipTime: number | null = null;
  try {
    const header = asObject(await rpc.call("getblockheader", [bestBlockHash]), "getblockheader");
    tipTime = asNumber(header["time"], "time");
  } catch (e) {
    if (!(e instanceof FlashNodeError) || e.kind === "AUTH" || e.kind === "UNREACHABLE" || e.kind === "TIMEOUT") throw e;
    tipTime = null; // an unreadable tip time is reported as unknown, never as fresh
  }
  const peers: PeerSummary = { count: rawPeers.length, reportedHeights: [], subversions: [] };
  for (const p of rawPeers) {
    const o = asObject(p, "peer");
    if (typeof o["startingheight"] === "number" && o["startingheight"] > 0) peers.reportedHeights.push(o["startingheight"]);
    if (typeof o["subver"] === "string") peers.subversions.push(o["subver"].slice(0, 60));
  }
  const node: NodeSnapshot = {
    version: asNumber(net["version"], "version"),
    subversion: asString(net["subversion"], "subversion").slice(0, 60),
    protocolVersion: asNumber(net["protocolversion"], "protocolversion"),
    connections: asNumber(net["connections"], "connections"),
    chain: asString(info["chain"], "chain"),
    blocks: asNumber(info["blocks"], "blocks"),
    headers: asNumber(info["headers"], "headers"),
    bestBlockHash,
    verificationProgress: asNumber(info["verificationprogress"], "verificationprogress"),
    tipTime,
    tipAgeSeconds: tipTime === null ? null : Math.max(0, nowSec - tipTime),
    genesisHash: genesis,
    genesisMatches: genesis === FLASH_FACTS.mainnet.genesisHash,
  };
  return { node, peers };
}

export async function runNodeHealth(input: HealthInput): Promise<NodeHealth> {
  const now = input.now ?? ((): Date => new Date());
  const started = now();
  const nowSec = Math.floor(started.getTime() / 1000);
  const probe = input.probe ?? probeSeeds;

  const health: NodeHealth = {
    checkedAt: started.toISOString(),
    durationMs: 0,
    rpc: { configured: input.rpc !== null, missing: input.rpcMissing, ok: false },
    p2p: { tried: 0, handshakes: 0, refused: 0, timedOut: 0, wrongNetwork: 0, dnsOk: 0, dnsTotal: 0, reportedHeights: [], userAgents: [] },
    sync: { state: "UNKNOWN", independentSources: 0, independentMaxHeight: null, heightGap: null },
    address: { configured: input.address.length > 0, formatValid: false, nodeSaysMine: null },
    verdicts: undefined as never,
    nodeReached: false,
  };

  // The network probe and the node read are independent, so they run together (each is bounded).
  const [seedRun, nodeRun] = await Promise.allSettled([
    probe(input.seedOptions),
    input.rpc ? readNode(input.rpc, nowSec) : Promise.reject(new FlashNodeError("NOT_CONFIGURED", `Flashcoin node RPC is not configured (missing ${input.rpcMissing.join(", ") || "settings"})`)),
  ]);

  if (seedRun.status === "fulfilled") {
    const s = seedRun.value;
    health.p2p = {
      tried: s.tried,
      handshakes: s.counts.HANDSHAKE,
      refused: s.counts.REFUSED,
      timedOut: s.counts.TIMEOUT,
      wrongNetwork: s.counts.WRONG_NETWORK,
      dnsOk: s.dnsSeeds.filter((d) => d.ok).length,
      dnsTotal: s.dnsSeeds.length,
      reportedHeights: s.handshakes.map((h) => h.startHeight ?? 0).filter((h) => h > 0),
      userAgents: [...new Set(s.handshakes.map((h) => h.userAgent ?? "").filter(Boolean))].slice(0, 5),
    };
  }

  if (nodeRun.status === "fulfilled") {
    health.nodeReached = true;
    health.rpc.ok = true;
    health.node = nodeRun.value.node;
    health.peers = nodeRun.value.peers;
  } else {
    const e = nodeRun.reason;
    health.rpc.errorKind = e instanceof FlashNodeError ? e.kind : "UNKNOWN";
    health.rpc.message = e instanceof FlashNodeError ? e.message : "Unexpected error reading the node";
  }

  // Address: format is checked locally; ownership only by asking the node's wallet.
  if (health.address.configured) {
    const c = checkFlashAddress(input.address);
    health.address.formatValid = c.valid;
    if (c.kind) health.address.kind = c.kind;
    if (c.reason) health.address.reason = c.reason;
    if (c.valid && input.rpc && health.nodeReached) {
      try {
        const v = asObject(await input.rpc.call("validateaddress", [input.address]), "validateaddress");
        health.address.nodeSaysMine = v["isvalid"] === true && v["ismine"] === true;
      } catch {
        health.address.nodeSaysMine = null; // wallet not available: unknown, not "not mine"
      }
    }
  }

  // Sync: judged against peers that are independent of this node.
  const independent = [...(health.peers?.reportedHeights ?? []), ...health.p2p.reportedHeights];
  health.sync.independentSources = independent.length;
  health.sync.independentMaxHeight = independent.length ? median(independent) : null;
  if (health.node) {
    const n = health.node;
    const gap = health.sync.independentMaxHeight === null ? null : health.sync.independentMaxHeight - n.blocks;
    health.sync.heightGap = gap;
    if (n.tipAgeSeconds !== null && n.tipAgeSeconds > MAX_TIP_AGE_SECONDS) health.sync.state = n.headers > n.blocks ? "SYNCING" : "STALLED";
    else if (n.headers - n.blocks > 2 || n.verificationProgress < 0.999) health.sync.state = "SYNCING";
    else if (n.tipAgeSeconds === null) health.sync.state = "UNKNOWN";
    else health.sync.state = "SYNCED";
  }

  health.verdicts = verdicts(health);
  health.durationMs = now().getTime() - started.getTime();
  return health;
}

function verdicts(h: NodeHealth): NodeHealth["verdicts"] {
  const f = FLASH_FACTS.mainnet;

  const network: CheckVerdict = !h.nodeReached
    ? { status: "BLOCKED", evidence: `No node was read: ${h.rpc.message ?? "unknown"}. The genesis block hash cannot be compared until a node answers.` }
    : h.node && h.node.chain === f.chainId && h.node.genesisMatches
      ? { status: "PASS", evidence: `The node's block 0 is ${f.genesisHash} and it reports chain "${h.node.chain}" (read from getblockhash 0 and getblockchaininfo).` }
      : { status: "FAIL", evidence: `The node reports chain "${h.node?.chain ?? "?"}" and block 0 ${h.node?.genesisHash ?? "?"}; the original network is "${f.chainId}" with block 0 ${f.genesisHash}. This is a different chain.` };

  const peerCount = h.peers?.count ?? 0;
  const p = h.p2p;
  const p2pText = `Backend probe of ${p.tried} peer(s) on port ${f.p2pPort}: ${p.handshakes} completed the Flashcoin handshake, ${p.refused} refused, ${p.timedOut} timed out; DNS seeds answering: ${p.dnsOk}/${p.dnsTotal}.`;
  const connection: CheckVerdict =
    peerCount > 0
      ? { status: "PASS", evidence: `The node has ${peerCount} connected peer(s) (${(h.peers?.subversions ?? []).slice(0, 3).join(", ") || "versions not reported"}). ${p2pText}` }
      : p.handshakes > 0
        ? { status: "PASS", evidence: `${p2pText} Peer software: ${p.userAgents.join(", ") || "not reported"}.` }
        : { status: "BLOCKED", evidence: `No Flashcoin peer could be reached from the backend. ${p2pText}${h.nodeReached ? ` The node itself has ${peerCount} peers.` : ""}` };

  let node: CheckVerdict;
  if (!h.nodeReached || !h.node) {
    node = { status: "BLOCKED", evidence: `No node answered: ${h.rpc.message ?? "unknown"}.` };
  } else if (network.status !== "PASS") {
    node = { status: "BLOCKED", evidence: "The node is not on the original network, so its height means nothing." };
  } else if (h.sync.state !== "SYNCED") {
    node = { status: "BLOCKED", evidence: `Node state ${h.sync.state}: height ${h.node.blocks} of ${h.node.headers} headers, verification ${(h.node.verificationProgress * 100).toFixed(2)}%, newest block ${h.node.tipAgeSeconds ?? "unknown"} s old.` };
  } else if (h.sync.independentSources === 0 || h.sync.heightGap === null) {
    node = { status: "BLOCKED", evidence: `Node reports height ${h.node.blocks} but no independent peer reported a height to compare with, so the height is unverified.` };
  } else if (Math.abs(h.sync.heightGap) > HEIGHT_TOLERANCE_BLOCKS) {
    node = { status: "FAIL", evidence: `Node height ${h.node.blocks} differs from the independent peer median ${h.sync.independentMaxHeight ?? "?"} (from ${h.sync.independentSources} peer(s)) by ${Math.abs(h.sync.heightGap)} blocks (limit ${HEIGHT_TOLERANCE_BLOCKS}).` };
  } else {
    node = { status: "PASS", evidence: `Node height ${h.node.blocks} is within ${HEIGHT_TOLERANCE_BLOCKS} blocks of the independent peer median ${h.sync.independentMaxHeight ?? "?"} (${h.sync.independentSources} peer(s)); newest block ${h.node.tipAgeSeconds ?? "?"} s old; verification ${(h.node.verificationProgress * 100).toFixed(3)}%.` };
  }

  const a = h.address;
  const address: CheckVerdict = !a.configured
    ? { status: "BLOCKED", evidence: "FLASH_ADDRESS is not set. Receiving addresses must come from the node's own wallet." }
    : !a.formatValid
      ? { status: "FAIL", evidence: `FLASH_ADDRESS is not a valid Flashcoin mainnet address (${a.reason ?? "invalid"}).` }
      : a.nodeSaysMine === true
        ? { status: "PASS", evidence: `The address is a valid ${a.kind} address (version byte checked) and the node's wallet reports it holds the key (validateaddress ismine=true).` }
        : a.nodeSaysMine === false
          ? { status: "FAIL", evidence: "The address is well formed, but the node's wallet says it does not hold its key (ismine=false)." }
          : { status: "BLOCKED", evidence: "The address is well formed, but its key control cannot be proven: no wallet answered validateaddress." };

  return { network, connection, node, address };
}
