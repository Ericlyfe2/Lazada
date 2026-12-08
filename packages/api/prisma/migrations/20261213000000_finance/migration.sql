-- Commission rates, payment history and the manual/verified distinction. Additive.
ALTER TABLE "sellers" ADD COLUMN "commission_bps" INTEGER;
ALTER TABLE "payments" ADD COLUMN "verified" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "PaymentSource" AS ENUM ('MANUAL', 'PROVIDER');
CREATE TABLE "payment_events" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "status" "PaymentStatus" NOT NULL,
  "source" "PaymentSource" NOT NULL,
  "amount_minor" BIGINT NOT NULL,
  "reference" TEXT,
  "recorded_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "payment_events_order_id_idx" ON "payment_events"("order_id");
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Payments already recorded by hand; a repeated reference is kept on the first only.
INSERT INTO "payment_events" ("id", "order_id", "status", "source", "amount_minor", "reference", "created_at")
  SELECT gen_random_uuid()::text, "order_id", "status", 'MANUAL', "amount_minor",
         CASE WHEN row_number() OVER (PARTITION BY "status", "reference" ORDER BY "updated_at") = 1 THEN "reference" END,
         COALESCE("paid_at", "updated_at")
  FROM "payments" WHERE "status" IN ('PAID', 'REFUNDED');
CREATE UNIQUE INDEX "payment_events_paid_reference_key" ON "payment_events"("reference") WHERE "status" = 'PAID';

CREATE TABLE "commission_rates" (
  "id" TEXT NOT NULL,
  "bps" INTEGER NOT NULL,
  "set_by" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commission_rates_pkey" PRIMARY KEY ("id")
);
