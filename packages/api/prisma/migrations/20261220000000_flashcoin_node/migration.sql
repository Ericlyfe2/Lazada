-- CreateTable
CREATE TABLE "flashcoin_health_checks" (
    "id" TEXT NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trigger" TEXT NOT NULL,
    "node_reached" BOOLEAN NOT NULL,
    "result" JSONB NOT NULL,

    CONSTRAINT "flashcoin_health_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flashcoin_scan_cursors" (
    "network" TEXT NOT NULL,
    "last_block_hash" TEXT,
    "last_height" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "flashcoin_scan_cursors_pkey" PRIMARY KEY ("network")
);

-- CreateTable
CREATE TABLE "flashcoin_outputs" (
    "id" TEXT NOT NULL,
    "txid" TEXT NOT NULL,
    "vout" INTEGER NOT NULL,
    "address" TEXT NOT NULL,
    "amount_atomic" TEXT NOT NULL,
    "confirmations" INTEGER NOT NULL,
    "block_hash" TEXT,
    "state" TEXT NOT NULL DEFAULT 'DETECTED',
    "generated" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "flashcoin_outputs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "flashcoin_health_checks_checked_at_idx" ON "flashcoin_health_checks"("checked_at");

-- CreateIndex
CREATE INDEX "flashcoin_outputs_address_idx" ON "flashcoin_outputs"("address");

-- CreateIndex
CREATE UNIQUE INDEX "flashcoin_outputs_txid_vout_key" ON "flashcoin_outputs"("txid", "vout");
