-- Crypto deposits to the member wallet (ZazaPay). Additive only: two new tables and one new type.
-- CreateEnum
CREATE TYPE "WalletDepositStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCESSFUL', 'FAILED', 'CANCELLED', 'EXPIRED', 'REVIEW', 'REJECTED');

-- CreateTable
CREATE TABLE "wallet_deposits" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "coin" TEXT NOT NULL,
    "pay_units" BIGINT,
    "received_units" BIGINT NOT NULL DEFAULT 0,
    "address" TEXT,
    "provider_reference" TEXT,
    "status" "WalletDepositStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "decided_by" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "settled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_deposit_events" (
    "id" TEXT NOT NULL,
    "deposit_id" TEXT NOT NULL,
    "status" "WalletDepositStatus" NOT NULL,
    "source" TEXT NOT NULL,
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_deposit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_deposits_reference_key" ON "wallet_deposits"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_deposits_idempotency_key_key" ON "wallet_deposits"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_deposits_provider_reference_key" ON "wallet_deposits"("provider_reference");

-- CreateIndex
CREATE INDEX "wallet_deposits_user_id_created_at_idx" ON "wallet_deposits"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "wallet_deposits_status_updated_at_idx" ON "wallet_deposits"("status", "updated_at");

-- CreateIndex
CREATE INDEX "wallet_deposit_events_deposit_id_created_at_idx" ON "wallet_deposit_events"("deposit_id", "created_at");

-- AddForeignKey
ALTER TABLE "wallet_deposits" ADD CONSTRAINT "wallet_deposits_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_deposit_events" ADD CONSTRAINT "wallet_deposit_events_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "wallet_deposits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

