-- CreateEnum
CREATE TYPE "SupplierShipmentStatus" AS ENUM ('PENDING', 'IN_TRANSIT', 'DELIVERED', 'EXCEPTION');

-- AlterEnum
ALTER TYPE "SupplierIntegration" ADD VALUE 'XML_FEED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SyncJobKind" ADD VALUE 'ORDER_SYNC';
ALTER TYPE "SyncJobKind" ADD VALUE 'IMAGE_MIRROR';

-- AlterTable
ALTER TABLE "supplier_orders" ADD COLUMN     "last_synced_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "supplier_products" ADD COLUMN     "image_map" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "images_checked_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "supplier_shipments" (
    "id" TEXT NOT NULL,
    "supplier_order_id" TEXT NOT NULL,
    "tracking_number" TEXT NOT NULL,
    "carrier" TEXT,
    "tracking_url" TEXT,
    "status" "SupplierShipmentStatus" NOT NULL DEFAULT 'PENDING',
    "estimated_delivery" TIMESTAMP(3),
    "shipped_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_feed_uploads" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "products" INTEGER NOT NULL,
    "content" BYTEA NOT NULL,
    "uploaded_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_feed_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_shipments_supplier_order_id_tracking_number_key" ON "supplier_shipments"("supplier_order_id", "tracking_number");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_feed_uploads_supplier_id_key" ON "supplier_feed_uploads"("supplier_id");

-- AddForeignKey
ALTER TABLE "supplier_shipments" ADD CONSTRAINT "supplier_shipments_supplier_order_id_fkey" FOREIGN KEY ("supplier_order_id") REFERENCES "supplier_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_feed_uploads" ADD CONSTRAINT "supplier_feed_uploads_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

