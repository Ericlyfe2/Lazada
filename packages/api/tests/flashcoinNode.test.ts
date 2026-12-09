import http from "node:http";
import net from "node:net";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { FLASH_FACTS } from "@lazaada/shared";
import { checkFlashAddress, encodeAddress } from "../src/modules/flashcoin/address.js";
import { createRpc, moneyToAtomic, quoteMoney, type AllowedMethod, type FlashRpc } from "../src/modules/flashcoin/rpc.js";
import { FlashNodeError } from "../src/modules/flashcoin/errors.js";
import { parseVersionPayload, probePeer, probeSeeds } from "../src/modules/flashcoin/p2p.js";
import { runNodeHealth } from "../src/modules/flashcoin/health.js";
import { flashNodeConfig } from "../src/modules/flashcoin/config.js";

/**
 * SIMULATED. Every test in this file talks to a fake node or fake peer started on 127.0.0.1 by the test itself.
 * They prove the client code handles each answer correctly. They are NOT evidence that the real Flashcoin network
 * or a real node behaves this way; that is what `pnpm flashcoin:check` run against a real node is for.
 */

const hash160 = Buffer.alloc(20, 7);

describe("SIMULATED: address validation (checksummed Base58, version bytes from the node source)", () => {
  it("accepts well-formed mainnet pubkey and script addresses", () => {
    expect(checkFlashAddress(encodeAddress(FLASH_FACTS.mainnet.pubkeyAddressPrefix, hash160))).toEqual({ valid: true, kind: "pubkey" });
    expect(checkFlashAddress(encodeAddress(FLASH_FACTS.mainnet.scriptAddressPrefix, hash160))).toEqual({ valid: true, kind: "script" });
  });
  it("refuses a Bitcoin address, a testnet address, a bad checksum, a typo and junk", () => {
    expect(checkFlashAddress("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2").valid).toBe(false); // a real, valid BITCOIN address
    expect(checkFlashAddress(encodeAddress(111, hash160)).valid).toBe(false); // Flashcoin testnet version byte
    const good = encodeAddress(68, hash160);
    const typo = good.slice(0, -1) + (good.endsWith("a") ? "b" : "a");
    expect(checkFlashAddress(typo)).toMatchObject({ valid: false, reason: "bad checksum" });
    expect(checkFlashAddress("0OIl-not-base58-0OIl-not-base58").valid).toBe(false);
    expect(checkFlashAddress("").valid).toBe(false);
  });
});

describe("SIMULATED: money is read exactly (ten decimals)", () => {
  it("quotes money fields so JSON.parse cannot round them, then converts to exact base units", () => {
    const raw = '{"result":{"amount":123456789.1234567891,"txid":"a"}}';
    expect(JSON.parse(raw).result.amount).not.toBe("123456789.1234567891"); // the plain-JSON path loses digits
    const parsed = JSON.parse(quoteMoney(raw)) as { result: { amount: string } };
    expect(parsed.result.amount).toBe("123456789.1234567891");
    expect(moneyToAtomic(parsed.result.amount, "amount")).toBe(1_234_567_891_234_567_891n);
  });
  it("refuses a bare number, more than ten decimals, exponents and junk", () => {
    for (const bad of [1.5, "1e3", "1.12345678901", "abc", "", "--1"]) expect(() => moneyToAtomic(bad, "amount")).toThrow(FlashNodeError);
  });
});

/* ---------- fake JSON-RPC node ---------- */
type Handler = (req: { method: string; params: unknown[]; auth: string | undefined }) => { status?: number; body?: string; delayMs?: number };
async function fakeNode(handler: Handler): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const { method, params } = JSON.parse(data || "{}") as { method: string; params: unknown[] };
      const r = handler({ method, params, auth: req.headers.authorization });
      setTimeout(() => {
        res.writeHead(r.status ?? 200, { "content-type": "application/json" });
        res.end(r.body ?? JSON.stringify({ result: null, error: null, id: 1 }));
      }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((ok) => server.close(() => ok())) };
}
const ok = (result: unknown) => ({ body: JSON.stringify({ result, error: null, id: 1 }) });

describe("SIMULATED: RPC client failure handling", () => {
  const closers: (() => Promise<void>)[] = [];
  afterAll(async () => void (await Promise.all(closers.map((c) => c()))));
  const node = async (h: Handler) => {
    const n = await fakeNode(h);
    closers.push(n.close);
    return n.url;
  };

  it("sends basic auth and returns the result", async () => {
    let seen: string | undefined;
    const url = await node((r) => ((seen = r.auth), ok(42)));
    expect(await createRpc({ url, user: "u", password: "p" }).call("getblockcount")).toBe(42);
    expect(seen).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
  });
  it("tells wrong credentials (AUTH) apart from a node that is down (UNREACHABLE) and one that is slow (TIMEOUT)", async () => {
    const auth = await node(() => ({ status: 401, body: "" }));
    await expect(createRpc({ url: auth, user: "u", password: "SECRETPW" }).call("getblockcount")).rejects.toMatchObject({ kind: "AUTH" });
    const slow = await node(() => ({ ...ok(1), delayMs: 400 }));
    await expect(createRpc({ url: slow, user: "u", password: "p", timeoutMs: 80 }).call("getblockcount")).rejects.toMatchObject({ kind: "TIMEOUT" });
    const dead = http.createServer();
    await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
    const port = (dead.address() as AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    await expect(createRpc({ url: `http://127.0.0.1:${port}`, user: "u", password: "p" }).call("getblockcount")).rejects.toMatchObject({ kind: "UNREACHABLE" });
  });
  it("classifies malformed replies, node errors, unsupported methods and warm-up, and never leaks the password", async () => {
    const rpcOf = async (body: string, status = 200) => createRpc({ url: await node(() => ({ status, body })), user: "u", password: "SECRETPW" });
    await expect((await rpcOf("<html>not json</html>")).call("getblockcount")).rejects.toMatchObject({ kind: "MALFORMED" });
    await expect((await rpcOf('{"hello":1}')).call("getblockcount")).rejects.toMatchObject({ kind: "MALFORMED" });
    await expect((await rpcOf(JSON.stringify({ result: null, error: { code: -32601, message: "Method not found" } }), 404)).call("getblockcount")).rejects.toMatchObject({ kind: "UNSUPPORTED" });
    await expect((await rpcOf(JSON.stringify({ result: null, error: { code: -28, message: "Loading block index..." } }), 500)).call("getblockcount")).rejects.toMatchObject({ kind: "WARMING_UP" });
    const e = await (await rpcOf(JSON.stringify({ result: null, error: { code: -5, message: "Block not found" } }), 500)).call("getblock", ["x"]).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "RPC_ERROR", rpcCode: -5 });
    expect(String((e as Error).message)).not.toContain("SECRETPW");
  });
  it("cannot call a method outside the allow-list (no spending, no key export)", async () => {
    const rpc = createRpc({ url: "http://127.0.0.1:1", user: "u", password: "p" });
    for (const m of ["sendtoaddress", "dumpprivkey", "signrawtransaction", "walletpassphrase", "stop"]) {
      await expect(rpc.call(m as AllowedMethod)).rejects.toMatchObject({ kind: "UNSUPPORTED" });
    }
  });
});

/* ---------- fake P2P peer ---------- */
const sha256d = (b: Buffer) => createHash("sha256").update(createHash("sha256").update(b).digest()).digest();
function peerMessage(magic: Buffer, command: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(24);
  magic.copy(head, 0);
  head.write(command, 4, "ascii");
  head.writeUInt32LE(payload.length, 16);
  sha256d(payload).copy(head, 20, 0, 4);
  return Buffer.concat([head, payload]);
}
function versionBody(height: number, agent = "/Flashcoin:0.13.3/"): Buffer {
  const fixed = Buffer.alloc(80);
  fixed.writeInt32LE(70015, 0);
  return Buffer.concat([fixed, Buffer.from([agent.length]), Buffer.from(agent), (() => { const b = Buffer.alloc(4); b.writeInt32LE(height); return b; })(), Buffer.from([1])]);
}
async function fakePeer(mode: "good" | "wrongMagic" | "silent" | "http"): Promise<{ port: number; close: () => Promise<void> }> {
  const server = net.createServer((s) => {
    s.on("error", () => undefined);
    s.once("data", () => {
      if (mode === "good") s.write(peerMessage(Buffer.from(FLASH_FACTS.mainnet.messageStart, "hex"), "version", versionBody(1_234_567)));
      else if (mode === "wrongMagic") s.write(peerMessage(Buffer.from("f9beb4d9", "hex"), "version", versionBody(1)));
      else if (mode === "http") s.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as AddressInfo).port, close: () => new Promise((r) => { server.close(() => r()); (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.(); }) };
}

describe("SIMULATED: peer-to-peer handshake", () => {
  it("accepts a reply with the Flashcoin magic and reads the peer's height and software", async () => {
    const p = await fakePeer("good");
    const r = await probePeer("127.0.0.1", p.port, 2000);
    await p.close();
    expect(r).toMatchObject({ status: "HANDSHAKE", startHeight: 1_234_567, userAgent: "/Flashcoin:0.13.3/", protocolVersion: 70015 });
  });
  it("rejects another coin's magic, a web server, a silent host and a closed port", async () => {
    const wrong = await fakePeer("wrongMagic");
    expect((await probePeer("127.0.0.1", wrong.port, 1500)).status).toBe("WRONG_NETWORK");
    await wrong.close();
    const web = await fakePeer("http");
    expect((await probePeer("127.0.0.1", web.port, 1500)).status).toBe("WRONG_NETWORK");
    await web.close();
    const silent = await fakePeer("silent");
    expect((await probePeer("127.0.0.1", silent.port, 300)).status).toBe("TIMEOUT");
    await silent.close();
    const refused = http.createServer();
    await new Promise<void>((r) => refused.listen(0, "127.0.0.1", r));
    const port = (refused.address() as AddressInfo).port;
    await new Promise<void>((r) => refused.close(() => r()));
    expect((await probePeer("127.0.0.1", port, 1500)).status).toBe("REFUSED");
  });
  it("parses a version payload and refuses a short or inconsistent one", () => {
    expect(parseVersionPayload(versionBody(9))).toMatchObject({ startHeight: 9 });
    expect(parseVersionPayload(Buffer.alloc(10))).toBeNull();
  });
  it("probes a bounded sample once, with no retries", async () => {
    let calls = 0;
    const res = await probeSeeds({
      seeds: ["1.1.1.1", "2.2.2.2", "3.3.3.3"], dnsSeeds: ["seed.test"], maxPeers: 3,
      resolve: async () => ["9.9.9.9"], probe: async (host) => ((calls += 1), { host, status: "TIMEOUT" as const, ms: 1 }),
    });
    expect(calls).toBe(3);
    expect(res.dnsSeeds[0]).toMatchObject({ ok: true, addresses: ["9.9.9.9"] });
    expect(res.counts.TIMEOUT).toBe(3);
  });
});

/* ---------- node health verdicts ---------- */
const NOW = new Date("2026-12-09T12:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);
function rpcWith(over: Partial<{ chain: string; genesis: string; blocks: number; headers: number; progress: number; tipAge: number; peerHeights: number[]; ismine: boolean; fail: FlashNodeError }> = {}): FlashRpc {
  const o = { chain: "main", genesis: FLASH_FACTS.mainnet.genesisHash, blocks: 1000, headers: 1000, progress: 0.99999, tipAge: 120, peerHeights: [1000, 1001, 999], ismine: true, ...over };
  return {
    async call(method: AllowedMethod) {
      if (o.fail) throw o.fail;
      switch (method) {
        case "getblockchaininfo": return { chain: o.chain, blocks: o.blocks, headers: o.headers, bestblockhash: "ab".repeat(32), verificationprogress: o.progress } as never;
        case "getnetworkinfo": return { version: 130302, subversion: "/Flashcoin:0.13.3.2/", protocolversion: 70015, connections: o.peerHeights.length } as never;
        case "getblockhash": return o.genesis as never;
        case "getpeerinfo": return o.peerHeights.map((h) => ({ startingheight: h, subver: "/Flashcoin:0.13.3.2/" })) as never;
        case "getblockheader": return { time: nowSec - o.tipAge } as never;
        case "validateaddress": return { isvalid: true, ismine: o.ismine } as never;
        default: throw new FlashNodeError("UNSUPPORTED", method);
      }
    },
  };
}
const goodAddress = encodeAddress(68, hash160);
const noPeers = async () => ({ tried: 0, dnsSeeds: [], results: [], handshakes: [], counts: { HANDSHAKE: 0, WRONG_NETWORK: 0, REFUSED: 0, TIMEOUT: 0, CLOSED: 0, ERROR: 0 } });
const health = (rpc: FlashRpc | null, address = goodAddress) => runNodeHealth({ rpc, rpcMissing: rpc ? [] : ["FLASH_RPC_URL"], address, now: () => NOW, probe: noPeers });

describe("SIMULATED: node health verdicts (they only ever come from what the node answered)", () => {
  it("passes network, connection, node and address for a synced node on the right chain", async () => {
    const h = await health(rpcWith());
    expect(Object.fromEntries(Object.entries(h.verdicts).map(([k, v]) => [k, v.status]))).toEqual({ network: "PASS", connection: "PASS", node: "PASS", address: "PASS" });
  });
  it("is BLOCKED, not PASS, with no node configured, and invents no numbers", async () => {
    const h = await health(null);
    expect(h.nodeReached).toBe(false);
    expect(h.node).toBeUndefined();
    expect(h.verdicts.network.status).toBe("BLOCKED");
    expect(h.verdicts.node.status).toBe("BLOCKED");
    expect(h.verdicts.address.status).toBe("BLOCKED"); // key control cannot be shown without a wallet
  });
  it("FAILS a node on a different chain (wrong genesis or chain name)", async () => {
    expect((await health(rpcWith({ genesis: "00".repeat(32) }))).verdicts.network.status).toBe("FAIL");
    expect((await health(rpcWith({ chain: "test" }))).verdicts.network.status).toBe("FAIL");
    expect((await health(rpcWith({ genesis: "00".repeat(32) }))).verdicts.node.status).toBe("BLOCKED");
  });
  it("does not pass a node that is still syncing, stalled, or far from what independent peers report", async () => {
    expect((await health(rpcWith({ headers: 5000, progress: 0.2 }))).verdicts.node.status).toBe("BLOCKED");
    expect((await health(rpcWith({ tipAge: 99_999 }))).sync.state).toBe("STALLED");
    expect((await health(rpcWith({ blocks: 500, headers: 500, peerHeights: [1000, 1001, 1002] }))).verdicts.node.status).toBe("FAIL");
  });
  it("cannot verify height without any independent peer", async () => {
    const h = await health(rpcWith({ peerHeights: [] }));
    expect(h.verdicts.node.status).toBe("BLOCKED");
    expect(h.verdicts.node.evidence).toMatch(/unverified/);
  });
  it("reports node failures as the node's failure, per kind", async () => {
    for (const kind of ["AUTH", "UNREACHABLE", "TIMEOUT", "MALFORMED"] as const) {
      const h = await health(rpcWith({ fail: new FlashNodeError(kind, `x ${kind}`) }));
      expect(h.nodeReached).toBe(false);
      expect(h.rpc.errorKind).toBe(kind);
      expect(h.verdicts.network.status).toBe("BLOCKED");
    }
  });
  it("only passes the address when the node wallet says it holds the key", async () => {
    expect((await health(rpcWith({ ismine: false }))).verdicts.address.status).toBe("FAIL");
    expect((await health(rpcWith(), "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2")).verdicts.address.status).toBe("FAIL");
    expect((await health(rpcWith(), "")).verdicts.address.status).toBe("BLOCKED");
  });
});

describe("Flashcoin node configuration", () => {
  const keep = { ...process.env };
  const set = (e: Record<string, string>) => { for (const k of Object.keys(process.env).filter((k) => k.startsWith("FLASH_RPC") || k.startsWith("FLASH_P2P") || k === "FLASH_NODE_HEALTH_INTERVAL")) delete process.env[k]; Object.assign(process.env, e); };
  afterAll(() => { process.env = keep; });

  it("lists missing names and never values", () => {
    set({});
    const r = flashNodeConfig();
    expect(r.config).toBeNull();
    expect(r.missing).toEqual(["FLASH_RPC_URL", "FLASH_RPC_USER", "FLASH_RPC_PASSWORD"]);
  });
  it("accepts https and private-network http, refuses public http, embedded credentials and a wrong P2P port", () => {
    set({ FLASH_RPC_URL: "https://node.example.com:9332", FLASH_RPC_USER: "u", FLASH_RPC_PASSWORD: "pw" });
    expect(flashNodeConfig().config).not.toBeNull();
    set({ FLASH_RPC_URL: "http://10.0.0.5:9332", FLASH_RPC_USER: "u", FLASH_RPC_PASSWORD: "pw" });
    expect(flashNodeConfig().config).not.toBeNull();
    set({ FLASH_RPC_URL: "http://203.0.113.9:9332", FLASH_RPC_USER: "u", FLASH_RPC_PASSWORD: "pw" });
    const pub = flashNodeConfig();
    expect(pub.config).toBeNull();
    expect(pub.problems.join(" ")).toMatch(/clear text/);
    expect(JSON.stringify(pub)).not.toContain("pw");
    set({ FLASH_RPC_URL: "https://u:SECRET@node.example.com", FLASH_RPC_USER: "u", FLASH_RPC_PASSWORD: "pw" });
    expect(flashNodeConfig().config).toBeNull();
    set({ FLASH_P2P_PORT: "17107" });
    expect(flashNodeConfig().problems.join(" ")).toMatch(/7107/);
  });
});
