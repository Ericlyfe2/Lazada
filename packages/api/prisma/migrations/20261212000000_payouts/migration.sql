-- Commission per shipment and payouts to shops. Additive; existing shipments get 10%.
CREATE TABLE "payouts" (
  "id" TEXT NOT NULL,
  "seller_id" TEXT NOT NULL,
  "amount_minor" BIGINT NOT NULL,
  "reference" TEXT NOT NULL,
  "recorded_by" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "payouts_seller_id_created_at_idx" ON "payouts"("seller_id", "created_at");
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shipments"
  ADD COLUMN "commission_bps" INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN "commission_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "payout_id" TEXT,
  ADD COLUMN "reversal_payout_id" TEXT;
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_reversal_payout_id_fkey" FOREIGN KEY ("reversal_payout_id") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

UPDATE "shipments" s SET "commission_minor" = (t.total * 1000 + 5000) / 10000
  FROM (SELECT "order_id", "seller_id", SUM("unit_price_minor" * "qty")::BIGINT AS total FROM "order_items" GROUP BY "order_id", "seller_id") t
  WHERE t."order_id" = s."order_id" AND t."seller_id" = s."seller_id";
