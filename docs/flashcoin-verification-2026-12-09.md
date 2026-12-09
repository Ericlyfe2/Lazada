# Flashcoin (FLASH) verification report

Date of audit: 2026-12-09. Decision: **NO-GO. Real Flashcoin payments stay disabled.**

This is the written go/no-go report the payments brief asks for (section 7.2). Every line says what was actually
seen. Nothing is marked as passing without evidence, and nothing was assumed from a marketing page.

## What was inspected

| Source | What was read |
| --- | --- |
| `github.com/flash-coin/flash-fullnode` (branch `master`) | `README.md`, `src/config.h`, `src/chainparams.cpp`, `src/consensus/consensus.h`, the file tree (1,543 files), releases, commits |
| `github.com/flash-coin/insight-flash-api` | repository metadata and last commits |
| `github.com/flash-coin/flashcore-node` | repository metadata (description: "flashcore-node v4.0 for Flashcoin v0.13.3.2 with BLS") |
| The 25 public repositories of the `flash-coin` organisation | last push dates |
| Network | DNS lookup of `dnsseed.flashcointools.com`; TCP connections to the hard-coded seed nodes on the mainnet P2P port |
| `https://flashcoin.io` (the website the README points to) | one HTTPS request |

The audit machine had no Flashcoin node, no Flashcoin wallet and no price feed. That limits what could be proven,
and the table below shows it.

## What the asset is

Flashcoin Core is a **UTXO coin with its own blockchain**, a derivative of Litecoin Core 0.13.x (MIT licence). It is
not an ERC-20, BEP-20 or Solana token, and any EVM token also called "FLASH" is a different asset. The genesis block
carries the text "Uni.Cash 27/01/2016 21:30:00 We are all one body." (the code was forked from another coin).

Facts read from the source (they describe what the software says; they were not compared with a running node):

| Item | Value | Where |
| --- | --- | --- |
| Mainnet genesis block hash | `aa0cf4f5ce0a3c550ce5674c1e808c417cf5077b4e95bda1d6fbaeaf4258972b` | `src/config.h` `CONF_GENESIS_BLOCK` |
| Genesis merkle root | `a1e405ddcb5dacf2953ad79660992ce5c88d8bb2dbdeecb3b9eb523cd43ce5c0` | `CONF_BLOCK_HASH_MERKLE_ROOT` |
| Network magic (message start) | `fb c0 b6 db` | `src/chainparams.cpp` |
| P2P port (mainnet / testnet) | 7107 / 17107 | `CONF_PORT`, `CONF_TESTNET_PORT` |
| Testnet genesis hash | `04c3466b5bccc7094d34baa4ccf518bc505d6e4b56798c7885b89bc181d51038` | `CONF_GENESIS_BLOCK_TESTNET` |
| Address version bytes (mainnet) | public key 68, script 130, secret key 196 | `CONF_PUBKEY_ADDRESS` and the lines after it |
| Smallest unit | 1 FLASH = 10,000,000,000 base units (**ten decimals**, not eight) | `COIN` in `src/config.h` |
| Maximum supply | 900,000,000 FLASH | `MAX_MONEY` |
| Block spacing, halving, maturity | 150 s, every 840,000 blocks, 100 blocks | `chainparams.cpp`, `consensus.h` |
| Fee limits | at most 0.1 FLASH per transaction; warning above 0.01 FLASH per kB | `consensus.h` |
| Release | one release, `0.13.3.2`, published 2019-05-16 | GitHub releases |
| Latest commits | `flash-fullnode` default branch 2019-11-22; `insight-flash-api` 2019-06-27; `flashcore-node` 2020-03-11 | GitHub API |

The ten-decimal precision matters: code that assumed the usual eight decimals would charge ten times too little or
too much. The exact arithmetic, which rounds an amount **up** so a customer never underpays, is in
`packages/shared/src/flashcoin.ts` with its tests in `flashcoin.test.ts`.

## The sixteen requirements

The admin Payments page shows this same table, live, from `GET /api/v1/admin/payments/flashcoin`.

| # | Requirement | Result | Evidence |
| --- | --- | --- | --- |
| 1 | The exact original FLASH asset | **Pass** | Identified from source (above). |
| 2 | The authentic blockchain network | Blocked | Needs a node whose first block hash equals the genesis hash above, then `FLASH_ASSET_ATTESTATION`. No node was checked. |
| 3 | A verifiable current network connection | Blocked | The audit computer could not open TCP 7107 to any of 10 seed nodes, or to the one address the DNS seed returned (6 s timeout; the same computer reached google.com). That may be a local firewall, so it proves nothing either way. `flashcoin.io` failed with an expired TLS certificate. |
| 4 | A working, synchronised node or independently verified data source | Blocked | None configured. No public explorer is known to exist; the explorer API was last updated 2019-06-27. |
| 5 | Receiving addresses whose keys Lazaada controls | Blocked | None configured, and nothing yet proves key control. |
| 6 | Detect incoming transactions | Blocked | Not built. See "Why the receiving code is not written". |
| 7 | Retrieve transaction details | Blocked | Not built. |
| 8 | Establish the confirmation count | Blocked | Not built. Policy: 6 confirmations. |
| 9 | Tell confirmed, unconfirmed, rejected and orphaned transactions apart | Blocked | Not built. |
| 10 | Prove the funds reached the intended address | Blocked | Not built. |
| 11 | The smallest unit and exact decimal precision | **Pass** | Ten decimals, from source; integer arithmetic implemented and tested. |
| 12 | Current transaction fee calculation | Blocked | Fee limits are in the source, but the fee the live network needs can only be read from a live node. |
| 13 | A reliable way to value FLASH against GHS | Blocked | No price source and no exchange or market for FLASH was verified. No price was invented. |
| 14 | A realistic way to hold or convert received FLASH | Blocked | No custody or conversion plan. Cleared only by a person setting `FLASH_RISK_REVIEW=completed`. |
| 15 | A documented method for chain reorganisations | Blocked | Policy written (wait for confirmations, move a payment that loses them to review; the state machine already has `REORGED`). The detector is not built. |
| 16 | Evidence the integration can be maintained and monitored | Blocked | Developer activity is low (one release in 2019; last default-branch commit 2019-11-22). GitHub's advisory list is empty for both repositories (checked 2026-12-09), but none being published for software this old does not mean it is safe. |

Two further switches must also be on: `FLASHCOIN_PAYMENTS_ENABLED` and `PAYMENTS_LIVE`.

Result: 2 pass, 14 blocked. The gate (`flashcoinGate` in `providers/flash.ts`) only opens when **all** pass, and it
is tested to stay closed even when every setting is filled in, because items 6 to 10 and 15 need code that can
only be written and tested against a real node.

## Why the receiving code is not written

The brief says to build the receiving, confirmation, quote and reorganisation logic only if the gate passes, and to
test against the real original network where possible. No node was available. Code that parses node responses,
detects deposits or counts confirmations, written without a node to run it against, would only be tested against
the author's own guesses at the responses. A green mocked test would then look like proof that Flashcoin works when
it proves nothing about the real network. So that code is deliberately absent, and the gate says so (`Not built or
tested`).

What exists and is safe: the exact amount arithmetic, the database tables (`flashcoin_payments`), the attempt state
machine including `REORGED`, the admin report, and a client that refuses every call with `FLASH_UNVERIFIED`.

Refunds: a payment on a UTXO chain cannot be reversed by Lazaada. Any refund would be a new, separate transfer, sent
to an address the customer supplies, at a rate set at that time. No automatic Flashcoin refund exists.

## What would have to happen to turn it on

1. Run an original-network node (`flash-fullnode` 0.13.3.2) and let it synchronise.
2. Check its first block hash equals `aa0cf4f5…258972b`, then set `FLASH_ASSET_ATTESTATION=original-flash-coin-utxo`.
3. Generate a receiving address in a wallet Lazaada controls, and record how the key is stored.
4. Find a real market for FLASH, a price source Lazaada trusts and a plan to sell or hold what it receives.
5. Write the deposit watcher, the confirmation reader and the reorg handling against that node, with tests that run
   against the node (a test network exists: port 17107), and record each result.
6. A person completes the risk review and sets `FLASH_RISK_REVIEW=completed`.
7. Only then set `FLASHCOIN_PAYMENTS_ENABLED=true` and `PAYMENTS_LIVE=true`.

## How to repeat the checks

```
curl -s https://api.github.com/repos/flash-coin/flash-fullnode
curl -s https://raw.githubusercontent.com/flash-coin/flash-fullnode/master/src/config.h
node -e "require('dns').promises.resolve4('dnsseed.flashcointools.com').then(console.log)"
```
