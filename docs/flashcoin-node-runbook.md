# Flashcoin node runbook

The node runs on its own server, never inside the Vercel API or the browser.

1. Build `github.com/flash-coin/flash-fullnode` release 0.13.3.2 (Litecoin 0.13 build instructions in its `doc/build-unix.md`).
2. `flashcoin.conf`: `server=1`, `txindex=1`, `rpcuser=...`, `rpcpassword=<long random>`, `rpcallowip=<API host or private net only>`, `rpcbind=<private address>`, `listen=1`. Do not open 9332 to the internet. Open outbound 7107; open inbound 7107 only if you want to accept peers.
3. Put RPC behind https (reverse proxy) or a private network. The API refuses plain http to a public address.
4. Let it sync. Confirm with `flashcoin-cli getblockhash 0` that the result is `aa0cf4f5ce0a3c550ce5674c1e808c417cf5077b4e95bda1d6fbaeaf4258972b`.
5. `flashcoin-cli getnewaddress` for the single address in `FLASH_ADDRESS`. Keep the wallet nearly empty; sweep to cold storage. Back up `wallet.dat` offline and monitor disk, uptime and the process on this server (the API cannot see them).
6. Set `FLASH_RPC_URL`, `FLASH_RPC_USER`, `FLASH_RPC_PASSWORD`, `FLASH_ADDRESS` in the API host's server-side environment only.
7. From the API host run `pnpm --filter @lazaada/api flashcoin:check`, or press "Run health check" in Admin, Payments. Read the evidence; do not edit it.
