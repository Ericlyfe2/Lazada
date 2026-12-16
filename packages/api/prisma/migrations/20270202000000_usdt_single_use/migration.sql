-- One on-chain transfer may pay for one order only. The service checks this; the index holds it when two requests race.
CREATE UNIQUE INDEX IF NOT EXISTS "payment_attempts_usdt_txid_once"
  ON "payment_attempts" ("provider_reference")
  WHERE "provider" = 'USDT_TRC20' AND "status" = 'SUCCEEDED';
