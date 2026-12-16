// In-memory stand-in for the Tronscan API, used by the tests only. Never deploy it.
// It serves GET /api/transaction-info?hash=... from a map the test fills, mirroring the real response shape
// (confirmed, confirmations, contractRet, revert, trc20TransferInfo[]). An unknown hash returns {}, like the real API.
import { createServer } from "node:http";
import { URL } from "node:url";

export const USDT_TRC20_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

export function startFakeTronscan(port = 0) {
  // state.txs: lowercased hash -> { confirmed, confirmations, contractRet, revert, transfers: [{ to, amount_str, contract?, from? }] }
  const state = { txs: new Map(), requests: [] };

  const bodyFor = (hash) => {
    const tx = state.txs.get(hash);
    if (!tx) return {};
    return {
      hash,
      block: 88884806,
      timestamp: tx.timestamp ?? Date.now(),
      confirmed: tx.confirmed ?? true,
      confirmations: tx.confirmations ?? 25,
      contractRet: tx.contractRet ?? "SUCCESS",
      revert: tx.revert ?? false,
      trc20TransferInfo: (tx.transfers ?? []).map((t) => ({
        symbol: "USDT",
        to_address: t.to,
        from_address: t.from ?? "TJXsRMkeK3UhpBmdLQbqMRHVEdUhKGzXmb",
        contract_address: t.contract ?? USDT_TRC20_CONTRACT,
        type: "Transfer",
        decimals: 6,
        name: "Tether USD",
        amount_str: String(t.amount_str),
        status: 0,
      })),
    };
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/transaction-info") {
      const hash = (url.searchParams.get("hash") ?? "").toLowerCase();
      state.requests.push(hash);
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(bodyFor(hash)));
    }
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: "not found" }));
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const { port: bound } = server.address();
      resolve({ url: `http://127.0.0.1:${bound}`, state, server, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

/** Test helper: record `hash` as a confirmed USDT transfer of `amountUnits` (smallest units) to `address`. */
export function markPaid(state, hash, address, amountUnits, over = {}) {
  state.txs.set(hash.toLowerCase(), {
    confirmed: over.confirmed,
    confirmations: over.confirmations,
    contractRet: over.contractRet,
    revert: over.revert,
    timestamp: over.timestamp,
    transfers: [{ to: address, amount_str: amountUnits, ...(over.contract ? { contract: over.contract } : {}) }],
  });
}
