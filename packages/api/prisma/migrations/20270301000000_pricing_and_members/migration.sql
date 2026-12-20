-- Additive only: new columns, tables and types. No existing row or column is changed or removed.
-- Every account gets a wallet ID from this sequence, existing accounts included.
CREATE SEQUENCE "wallet_code_seq" START 100001;

-- CreateEnum
CREATE TYPE "PriceMethod" AS ENUM ('MARGIN', 'MARKUP', 'PROFIT');

-- CreateEnum
CREATE TYPE "ImageStatus" AS ENUM ('EXACT', 'GENERIC', 'PENDING');

-- CreateEnum
CREATE TYPE "WalletTxKind" AS ENUM ('DEPOSIT', 'WITHDRAWAL', 'CREDIT', 'DEBIT', 'PROMO_CREDIT', 'PROMO_DEBIT');

-- CreateEnum
CREATE TYPE "WalletRequestKind" AS ENUM ('DEPOSIT', 'WITHDRAWAL');

-- CreateEnum
CREATE TYPE "WalletRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'ANSWERED', 'CLOSED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "can_deposit" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "can_withdraw" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "username" TEXT,
ADD COLUMN     "wallet_code" TEXT NOT NULL DEFAULT ('LZD-WAL-'::text || (nextval('wallet_code_seq'::regclass))::text);

-- CreateTable
CREATE TABLE "product_pricing" (
    "product_id" TEXT NOT NULL,
    "competitor_price_minor" BIGINT,
    "competitor_name" TEXT NOT NULL DEFAULT '',
    "competitor_url" TEXT NOT NULL DEFAULT '',
    "competitor_page_date" DATE,
    "competitor_checked_at" DATE,
    "supplier_name" TEXT NOT NULL DEFAULT '',
    "supplier_url" TEXT NOT NULL DEFAULT '',
    "supplier_currency" TEXT NOT NULL DEFAULT 'USD',
    "supplier_cost_minor" BIGINT,
    "supplier_fx_scaled" BIGINT,
    "supplier_fx_at" TIMESTAMP(3),
    "shipping_minor" BIGINT NOT NULL DEFAULT 0,
    "duties_minor" BIGINT NOT NULL DEFAULT 0,
    "taxes_minor" BIGINT NOT NULL DEFAULT 0,
    "local_delivery_minor" BIGINT NOT NULL DEFAULT 0,
    "other_minor" BIGINT NOT NULL DEFAULT 0,
    "method" "PriceMethod",
    "method_value" BIGINT,
    "cost_verified_at" TIMESTAMP(3),
    "cost_verified_by" TEXT,
    "image_status" "ImageStatus" NOT NULL DEFAULT 'PENDING',
    "image_source" TEXT NOT NULL DEFAULT '',
    "review_note" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_pricing_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "wallet_transactions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" "WalletTxKind" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "request_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_requests" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" "WalletRequestKind" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "WalletRequestStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_admin_notes" (
    "user_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updated_by" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_admin_notes_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_messages" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "from_staff" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_request_id_key" ON "wallet_transactions"("request_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_idempotency_key_key" ON "wallet_transactions"("idempotency_key");

-- CreateIndex
CREATE INDEX "wallet_transactions_user_id_created_at_idx" ON "wallet_transactions"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_requests_idempotency_key_key" ON "wallet_requests"("idempotency_key");

-- CreateIndex
CREATE INDEX "wallet_requests_user_id_status_idx" ON "wallet_requests"("user_id", "status");

-- CreateIndex
CREATE INDEX "support_tickets_user_id_updated_at_idx" ON "support_tickets"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "support_messages_ticket_id_created_at_idx" ON "support_messages"("ticket_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "users_wallet_code_key" ON "users"("wallet_code");

-- AddForeignKey
ALTER TABLE "product_pricing" ADD CONSTRAINT "product_pricing_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_requests" ADD CONSTRAINT "wallet_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_admin_notes" ADD CONSTRAINT "user_admin_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

