-- Vouchers. Additive: two new tables, and two columns that leave every existing order as it was (no voucher, no discount).
CREATE TABLE "vouchers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "discount_minor" BIGINT NOT NULL,
    "min_order_minor" BIGINT NOT NULL,
    "budget_minor" BIGINT NOT NULL,
    "claimed_count" INTEGER NOT NULL DEFAULT 0,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vouchers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vouchers_amounts" CHECK ("discount_minor" > 0 AND "min_order_minor" >= "discount_minor"),
    CONSTRAINT "vouchers_dates" CHECK ("ends_at" > "starts_at"),
    -- Every claimed voucher can be used, so what has been claimed may never cost more than the budget.
    CONSTRAINT "vouchers_within_budget" CHECK ("claimed_count" >= 0 AND "claimed_count" * "discount_minor" <= "budget_minor")
);

CREATE TABLE "voucher_claims" (
    "voucher_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voucher_claims_pkey" PRIMARY KEY ("voucher_id","user_id")
);
CREATE INDEX "voucher_claims_user_id_idx" ON "voucher_claims"("user_id");
ALTER TABLE "voucher_claims" ADD CONSTRAINT "voucher_claims_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "vouchers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "voucher_claims" ADD CONSTRAINT "voucher_claims_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "orders" ADD COLUMN "voucher_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "discount_minor" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD CONSTRAINT "orders_discount" CHECK ("discount_minor" >= 0 AND "discount_minor" <= "subtotal_minor");
ALTER TABLE "orders" ADD CONSTRAINT "orders_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "vouchers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "orders_voucher_id_idx" ON "orders"("voucher_id");
-- One order per customer and voucher. A cancelled order gives the voucher back, so it does not count.
CREATE UNIQUE INDEX "orders_one_per_voucher" ON "orders"("user_id", "voucher_id") WHERE "voucher_id" IS NOT NULL AND "status" <> 'CANCELLED';

-- What a voucher took off, in the books: collected + voucher = commission + delivery + fee + the shops' share.
ALTER TYPE "LedgerEntryType" ADD VALUE 'VOUCHER';
