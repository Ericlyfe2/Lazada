-- Seller shops, per-seller shipments and payment records. Additive, with a backfill for existing orders.
CREATE TYPE "SellerStatus" AS ENUM ('PENDING', 'APPROVED', 'SUSPENDED');
CREATE TYPE "PaymentMethod" AS ENUM ('MOMO', 'COD');
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'PAID', 'REFUNDED', 'VOID');

ALTER TABLE "sellers"
  ADD COLUMN "status" "SellerStatus" NOT NULL DEFAULT 'APPROVED',
  ADD COLUMN "owner_id" TEXT,
  ADD COLUMN "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE UNIQUE INDEX "sellers_owner_id_key" ON "sellers"("owner_id");
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "order_items" ADD COLUMN "seller_id" TEXT, ADD COLUMN "variant_id" TEXT;
UPDATE "order_items" i SET "seller_id" = p."seller_id" FROM "products" p WHERE p."id" = i."product_id";

CREATE TABLE "shipments" (
  "id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "seller_id" TEXT NOT NULL,
  "status" "OrderStatus" NOT NULL DEFAULT 'PROCESSING',
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "shipments_order_id_seller_id_key" ON "shipments"("order_id", "seller_id");
CREATE INDEX "shipments_seller_id_status_idx" ON "shipments"("seller_id", "status");
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "payments" (
  "order_id" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
  "amount_minor" BIGINT NOT NULL,
  "reference" TEXT,
  "paid_at" TIMESTAMP(3),
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "payments_pkey" PRIMARY KEY ("order_id")
);
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "shipments" ("id", "order_id", "seller_id", "status")
  SELECT gen_random_uuid()::text, o."id", i."seller_id", o."status"
  FROM "orders" o JOIN "order_items" i ON i."order_id" = o."id"
  WHERE i."seller_id" IS NOT NULL
  GROUP BY o."id", i."seller_id", o."status";
INSERT INTO "payments" ("order_id", "method", "status", "amount_minor")
  SELECT "id", 'COD', 'PENDING', "total_minor" FROM "orders";
