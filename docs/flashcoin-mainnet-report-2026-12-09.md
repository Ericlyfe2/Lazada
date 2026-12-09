# Flashcoin mainnet enablement: diagnostic and final report

Date: 2026-12-09. **Result: Flashcoin stays DISABLED. 2 of 16 requirements pass, 14 are blocked, none fail.**
The one fact that decides everything: no Flashcoin node exists for Lazaada, and none of the original network's
seed nodes answered a real handshake from here. This report says exactly what was seen.

## 1. Diagnostic report (written before the repair)

| # | Question | Answer |
| --- | --- | --- |
| 1 | The actual error | The admin panel shows 14 numbered requirements (plus the feature flag) as BLOCKED. Nothing "crashes": the checks are not failing, they have no evidence. |
| 2 | Source files | `packages/api/src/modules/payments/providers/flash.ts` (`flashcoinGate`), `payments/config.ts` (`paymentConfig`), `payments/registry.ts` (`flashcoinReport`), `modules/admin/payments.ts` (`GET /admin/payments/flashcoin`), `packages/web/src/features/admin/AdminPayments.tsx` (`FlashcoinPanel`). |
| 3 | Affected function | `flashcoinGate()`. Checks 2 to 5 were **static**: "connection" was hard-coded BLOCKED text copied from a one-off audit, and "network" depended only on an operator-typed flag. The gate never contacted a node, a peer or an explorer, so it could not turn green even with a perfect node, and its evidence went stale the day it was written. |
| 4 | Why it occurs | (a) No node, RPC login or wallet address is configured (`FLASH_RPC_URL`, `FLASH_ADDRESS` unset). (b) The real network is not reachable (section 3). (c) The receiving, confirmation and reorg code was deliberately not written in the first pass. (d) No price source exists (section 6). |
| 5 | What had to change | Make checks 2 to 5 read live evidence (RPC and peer-to-peer); build the node client, scanner, classifier and health service; store every check; let an admin run a fresh check; keep the gate closed until 6 to 10 and 15 are proven on a real node. |
| 6 | How it is verified | Real probes from this machine's backend code (section 3), simulated tests clearly labelled as such, a full database test, and browser tests on desktop and phone (section 8). |

Repository search for the names in the brief: `FLASH_API_BASE_URL`, `FLASH_ADDRESS`, `FLASH_PRICE_SOURCE_URL`, `FLASH_NETWORK`,
`FLASH_ASSET_ATTESTATION`, `FLASH_RISK_REVIEW`, `FLASHCOIN_PAYMENTS_ENABLED` existed (config, env schema, gate, tests);
`FLASH_RPC_*`, `FLASH_P2P_PORT`, `FLASH_NODE_HEALTH_INTERVAL` did not. `flashcoin-mainnet` is the network id string.
`flashcore` and `flash-fullnode` appear only in documentation and evidence text. Port 7107 appears in `packages/shared/src/flashcoin.ts` and its test.

## 2. Asset identity (from the node source, branch master, read 2026-12-09)

Litecoin Core 0.13.x derivative, UTXO, own chain (not ERC-20/BEP-20/Solana). Genesis `aa0cf4f5…258972b`, magic `fb c0 b6 db`,
P2P 7107, **RPC default 9332** (`chainparamsbase.cpp`), address versions 68 / 130 / secret 196, `COIN = 10000000000` (ten decimals), max supply 900,000,000,
coinbase maturity 100, 150 s blocks. **Newly confirmed from source:**

- The node hard-codes **31 seed IPs and 2 DNS seeds** (`dnsseed.flashcointools.com`, `dnsseed.flashcoinpool.org`); the earlier audit used 10.
- RPC prints amounts with **ten decimals** (`ValueFromAmount` uses `%d.%010d`). Parsing them with plain `JSON.parse` loses digits. A test found and fixed exactly this in the new client (money fields are now read as exact strings).
- `getblock` takes a boolean `verbose` (no per-transaction detail) and Flashcoin Core 0.13 has **no per-user RPC permissions**, so "restricted RPC" is enforced by an allow-list in our client plus network isolation, not by the node.
- `listsinceblock` exists in the wallet RPC and reports transactions removed by a reorg: that is what the scanner uses.
- Correction: `flashcore-node`'s last default-branch commit is 2019-05-09 (the earlier "2020-03-11" was the repository's push date). Fixed in code and docs.

No consensus value was changed.

## 3. Network results (real, from this machine's backend code, 2026-12-09)

| Probe | Result |
| --- | --- |
| DNS seeds | Both resolve, to the **same single address** `198.54.117.242`. |
| P2P handshake (real `version` message with the Flashcoin magic) to all 32 distinct addresses on 7107, 8 s timeout | **0 handshakes.** 7 connection refused, 25 timed out. |
| Same probe via `pnpm flashcoin:check` (random sample of 16) | 0 handshakes, 5 refused, 11 timed out, DNS 2/2. |
| `flashcoin.io` | TLS certificate expired. |
| `explorer.flashcoin.io` | Does not resolve. |
| `flashcointools.com`, `flashcoinpool.org` (port 443) | Cannot connect. |
| CoinGecko search "flashcoin" | No such coin. |

How to read it: a *refused* connection is an answer from the remote host, so the network path works and nothing is listening on 7107
there (those seeds are dead). A *timeout* cannot be told apart from a dropped packet or a dead host. Google reachability was not used as evidence.
This was run from a development machine running the API's own code, **not from the Vercel deployment**; the production backend must run
`pnpm --filter @lazaada/api flashcoin:check` (or the admin button) on its own host to produce its own result.

**Blocker:** no reachable peer means a new node could not synchronise even if one were built. Nothing was invented around that.

## 4. Node deployment

**Not done, and why:** Docker is available here, but with no reachable peers a freshly built node would sit at height 0, which proves nothing,
and an API on Vercel serverless cannot host a node or a watcher. The runbook (`docs/flashcoin-node-runbook.md`) says how to deploy one on a separate server. Genuine
health (process, peers, height, best hash, sync, tip age, RPC, version, address ownership) is implemented and reported only when a node answers.
Disk usage and process uptime are not reported because the API cannot read a remote host; run that monitoring on the node server.

## 5. What was built (all under `packages/api/src/modules/flashcoin/`)

| File | Purpose |
| --- | --- |
| `rpc.ts` | Authenticated JSON-RPC client: 10 s timeout, size cap, no redirects, allow-list of 17 read/wallet-receive methods (no `sendtoaddress`, `dumpprivkey`, `signrawtransaction`), exact money parsing, typed errors. |
| `errors.ts` | `NOT_CONFIGURED, UNREACHABLE, TIMEOUT, AUTH, MALFORMED, RPC_ERROR, UNSUPPORTED, WARMING_UP, WRONG_NETWORK`: a node failure is never reported as "invalid payment". |
| `p2p.ts` | Real handshake probe, DNS-seed resolution, bounded sample, one attempt per peer, no retry loops. |
| `health.ts` | Reads the node (chain, block 0 hash, headers, verification, tip age, peers, version), compares height with **independent peers**, validates the address, produces verdicts for checks 2 to 5. |
| `address.ts` | Base58Check with the mainnet version bytes (rejects Bitcoin and testnet addresses). Key control is only accepted from the node wallet's `ismine`. |
| `config.ts` | Validates `FLASH_RPC_*`, `FLASH_P2P_PORT` (must be 7107), `FLASH_NODE_HEALTH_INTERVAL`; refuses public `http`, embedded credentials; names, never values. |
| `classify.ts` | State machine DETECTED, UNCONFIRMED, CONFIRMING, CONFIRMED, REJECTED, ORPHANED, UNDER_REVIEW; exact / under / over / late / duplicate / wrong-address / multiple-output / coinbase-maturity / reorg handling with integer base units. Only an exact, on-time, correctly addressed, fully confirmed payment is ever `CREDIT`. |
| `scanner.ts` | Polling scanner on `listsinceblock` with a persistent cursor that trails the tip by 10 blocks, rewinds when its block was reorganised away, and moves only after a successful stored scan. |
| `service.ts` | Stores health checks and scan results (one DB transaction per scan), keeps the fail-closed health cache the payment gate reads. |

Other changes: gate checks 2 to 5 now take their status only from a stored real check no older than 30 minutes; operator attestation is now an
*additional* requirement and can never replace evidence; `POST /admin/payments/flashcoin/health-check` (permission `payments:manage`, rate limited, audited, takes no input, so nobody can set a result);
admin panel shows node facts, setup problems, last time a node answered and the 16 requirements; the daily payments cron runs a guarded node check and logs `flashcoin.node_unhealthy`/`flashcoin.reorg_seen`
without ever failing MTN MoMo or Telecel Cash work; migration `20261220000000_flashcoin_node` (additive: `flashcoin_health_checks`, `flashcoin_scan_cursors`, `flashcoin_outputs` unique on txid+vout).

**Not built, on purpose:** the checkout wiring (per-attempt address allocation, quote and QR, settlement from `CREDIT`) is **not connected** to the money path. The Flashcoin
provider client still refuses every call. Connecting unverified code to settlement before it has run against a real node is the risk this gate exists to prevent.

## 6. Exchange rate and treasury (check 13, 14)

No exchange or price source for the original Flashcoin was found (CoinGecko returned nothing; no explorer or market site is reachable). There is therefore no credible pricing,
liquidity or way to convert received FLASH. Checkout stays disabled. The quote storage already exists (`flashcoin_payments`: rate, expiry, amount, address) and the amount maths rounds up; no rate was invented.

## 7. The 16 requirements

| # | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Exact original FLASH asset | **PASS** | Source facts above. |
| 2 | Authentic network | BLOCKED | Needs a node answering with block 0 `aa0cf4f5…`. None. |
| 3 | Current network connection | BLOCKED | 0 of 32 seed addresses completed the handshake. |
| 4 | Synchronised node / independent data source | BLOCKED | No node; no explorer exists; no peer reported a height. |
| 5 | Controlled receiving addresses | BLOCKED | Needs a node wallet (`ismine`). |
| 6 | Detect incoming transactions | BLOCKED | Scanner built, simulated tests only. |
| 7 | Retrieve transaction details | BLOCKED | Same. |
| 8 | Confirmation count | BLOCKED | Classifier built; 6-confirmation and 100-block maturity values come from source and policy, unverified on a real chain. |
| 9 | State classification | BLOCKED | Built, simulated only. |
| 10 | Funds reached the address | BLOCKED | Built, simulated only. |
| 11 | Smallest unit and precision | **PASS** | Ten decimals from source; exact integer arithmetic; RPC parsing now exact too. |
| 12 | Fee calculation | BLOCKED | Limits from source; the live fee needs a node. |
| 13 | GHS valuation | BLOCKED | No market found. |
| 14 | Hold/convert FLASH | BLOCKED | No plan; needs a person (`FLASH_RISK_REVIEW=completed`). |
| 15 | Reorg handling | BLOCKED | Detector built (cursor rewind, `removed`, `REVERSE` action), simulated only. |
| 16 | Maintainable and monitored | BLOCKED | Last release 2019-05-16; last commit 2019-11-22; monitoring now exists but there is nothing to monitor. |

Checks 6 to 10 and 15 stay BLOCKED by design until the same code has run against a real synchronised node. They cannot be made to pass from the admin screen.

## 8. Test results

| Suite | Result | Kind |
| --- | --- | --- |
| API (Vitest, Postgres) | **321 passed** (35 files), including 21 node/RPC/P2P/health/config, 18 classifier/scanner/store, 8 gate, permission matrix with the new route | Fake node and fake peer on 127.0.0.1 (**simulated**, labelled `SIMULATED`); the store tests use the real database. |
| Shared | 37 passed | Unit |
| Real-network | `pnpm flashcoin:check`: 0 handshakes (section 3) | **Real** |
| Browser (Playwright, Chromium) | **34 passed**, incl. the new Flashcoin panel on desktop and phone: panel loads, "Run health check" shows "Not answering…not configured", checks 2 and 4 BLOCKED, status stays Disabled, console clean (errors and warnings), no failed requests, no sideways scroll | Real browser, real API; outbound P2P probe switched off in tests |
| Lint / typecheck | clean | |

Simulated tests prove the code handles each node answer correctly. **They are not evidence that a real Flashcoin node answers this way.**
Reorg, under/over/late payment, duplicate, missed-block recovery, database rollback and scanner rewind are covered by simulated tests only.
Not tested because there is no node: real transaction retrieval, real confirmations, a real reorg.

## 9. Security

RPC login only in server env, never returned or logged (tested: a secret value never appears in the admin response); no signing, spending or key-export call can be made; `FLASH_RPC_URL` must be https or private-network http; health endpoint is admin-only, rate limited
(6/min) and audited by the existing admin audit middleware; DB writes are idempotent (unique txid+vout) and transactional; a Flashcoin outage cannot affect other payment methods (tested). Because the node's own RPC user can spend, **keep the wallet nearly empty
and sweep received FLASH to cold storage**, and never expose port 9332.

## 10. Remaining blockers and production steps

1. Run a `flash-fullnode` 0.13.3.2 node on a separate server (runbook), with an outbound path to peers on 7107. If no peer ever answers, the coin is effectively unreachable and the answer is "do not offer it".
2. Re-run the checks from the production backend. Check 2 passes only when block 0 matches.
3. Find a real market and a custody/conversion plan, then a person sets `FLASH_RISK_REVIEW=completed`.
4. Run the scanner and classifier against that node on the test network (port 17107) first, record the results, then connect address allocation, quotes and settlement behind the gate.
5. Only then `FLASH_ASSET_ATTESTATION`, `FLASHCOIN_PAYMENTS_ENABLED=true`, `PAYMENTS_LIVE=true`.
