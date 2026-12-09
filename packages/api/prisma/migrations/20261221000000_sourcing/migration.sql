-- CreateEnum
CREATE TYPE "ProductSource" AS ENUM ('SELLER', 'SOURCED');

-- CreateEnum
CREATE TYPE "SupplierKind" AS ENUM ('GHANAIAN', 'INTERNATIONAL');

-- CreateEnum
CREATE TYPE "SupplierIntegration" AS ENUM ('CSV_FEED', 'JSON_FEED', 'CJ_DROPSHIPPING', 'SHOPIFY', 'WOOCOMMERCE', 'DAWUROBO', 'MANUAL');

-- CreateEnum
CREATE TYPE "SupplierConnection" AS ENUM ('DRAFT', 'AWAITING_CREDENTIALS', 'CONNECTED', 'ERROR', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "SupplierVerification" AS ENUM ('UNVERIFIED', 'VERIFIED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "SupplierProductStatus" AS ENUM ('DISCOVERED', 'IMPORT_PENDING', 'IMPORTING', 'IMPORTED', 'NEEDS_REVIEW', 'APPROVED', 'PUBLISHED', 'OUT_OF_STOCK', 'PRICE_REVIEW', 'SUPPLIER_UNAVAILABLE', 'SUSPENDED', 'ARCHIVED', 'IMPORT_FAILED');

-- CreateEnum
CREATE TYPE "SyncJobKind" AS ENUM ('HEALTH_CHECK', 'DISCOVER', 'IMPORT', 'STOCK_SYNC');

-- CreateEnum
CREATE TYPE "SyncJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupplierOrderStatus" AS ENUM ('PENDING', 'SUBMITTED', 'CONFIRMED', 'REJECTED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'FAILED');

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "brand" TEXT,
ADD COLUMN     "source" "ProductSource" NOT NULL DEFAULT 'SELLER';

-- AlterTable
ALTER TABLE "sellers" ADD COLUMN     "is_platform" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "suppliers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "business_name" TEXT,
    "kind" "SupplierKind" NOT NULL,
    "country" TEXT NOT NULL,
    "city" TEXT,
    "address" TEXT,
    "category" TEXT,
    "contact_name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "website" TEXT,
    "integration" "SupplierIntegration" NOT NULL,
    "endpoint_url" TEXT,
    "auth_type" TEXT,
    "credentials_enc" TEXT,
    "credentials_hint" TEXT,
    "connection" "SupplierConnection" NOT NULL DEFAULT 'DRAFT',
    "verification" "SupplierVerification" NOT NULL DEFAULT 'UNVERIFIED',
    "currencies" TEXT[],
    "destinations" TEXT[],
    "agreement_status" TEXT,
    "notes" TEXT,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "auto_publish" BOOLEAN NOT NULL DEFAULT false,
    "auto_fulfil" BOOLEAN NOT NULL DEFAULT false,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "last_health_at" TIMESTAMP(3),
    "last_health_ok" BOOLEAN,
    "last_health_detail" TEXT,
    "last_discovered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_products" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "external_sku" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "brand" TEXT,
    "barcode" TEXT,
    "category_path" TEXT,
    "source_url" TEXT,
    "currency" TEXT NOT NULL,
    "images" JSONB NOT NULL DEFAULT '[]',
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "raw" JSONB,
    "content_hash" TEXT NOT NULL,
    "status" "SupplierProductStatus" NOT NULL DEFAULT 'DISCOVERED',
    "status_reason" TEXT,
    "product_id" TEXT,
    "origin_country" TEXT,
    "ship_days_min" INTEGER,
    "ship_days_max" INTEGER,
    "last_synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_variants" (
    "id" TEXT NOT NULL,
    "supplier_product_id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "sku" TEXT,
    "barcode" TEXT,
    "name" TEXT NOT NULL,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "cost_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "stock" INTEGER,
    "stock_at" TIMESTAMP(3),
    "weight_grams" INTEGER,
    "image_url" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_offers" (
    "id" TEXT NOT NULL,
    "supplier_variant_id" TEXT NOT NULL,
    "product_variant_id" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "shipping_minor" BIGINT,
    "ship_days_min" INTEGER,
    "ship_days_max" INTEGER,
    "landed_minor" BIGINT,
    "retail_minor" BIGINT,
    "margin_bps" INTEGER,
    "verified_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_price_calcs" (
    "id" TEXT NOT NULL,
    "offer_id" TEXT NOT NULL,
    "cost_minor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "fx_scaled" BIGINT NOT NULL,
    "fx_source" TEXT NOT NULL,
    "fx_at" TIMESTAMP(3) NOT NULL,
    "landed_minor" BIGINT NOT NULL,
    "retail_minor" BIGINT NOT NULL,
    "profit_minor" BIGINT NOT NULL,
    "margin_bps" INTEGER NOT NULL,
    "rule" JSONB NOT NULL,
    "outcome" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_price_calcs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_fx_rates" (
    "id" BIGSERIAL NOT NULL,
    "currency" TEXT NOT NULL,
    "rate_scaled" BIGINT NOT NULL,
    "source" TEXT NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_fx_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_category_maps" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "external_category" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_category_maps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_duplicates" (
    "id" TEXT NOT NULL,
    "supplier_product_id" TEXT NOT NULL,
    "candidate_product_id" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_duplicates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_sync_jobs" (
    "id" TEXT NOT NULL,
    "supplier_id" TEXT,
    "kind" "SyncJobKind" NOT NULL,
    "status" "SyncJobStatus" NOT NULL DEFAULT 'QUEUED',
    "params" JSONB NOT NULL DEFAULT '{}',
    "cursor" JSONB,
    "done" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "run_after" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "error" TEXT,
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_sync_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_sync_events" (
    "id" TEXT NOT NULL,
    "job_id" TEXT,
    "supplier_id" TEXT,
    "supplier_product_id" TEXT,
    "level" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "data" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_sync_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_orders" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "supplier_id" TEXT NOT NULL,
    "status" "SupplierOrderStatus" NOT NULL DEFAULT 'PENDING',
    "manual" BOOLEAN NOT NULL DEFAULT true,
    "items" JSONB NOT NULL,
    "cost_minor" BIGINT,
    "currency" TEXT,
    "external_order_id" TEXT,
    "tracking_number" TEXT,
    "carrier" TEXT,
    "tracking_url" TEXT,
    "rejection_reason" TEXT,
    "submitted_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "shipped_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "estimated_delivery" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sourcing_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sourcing_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "suppliers_kind_connection_idx" ON "suppliers"("kind", "connection");

-- CreateIndex
CREATE INDEX "supplier_products_supplier_id_status_idx" ON "supplier_products"("supplier_id", "status");

-- CreateIndex
CREATE INDEX "supplier_products_status_idx" ON "supplier_products"("status");

-- CreateIndex
CREATE INDEX "supplier_products_product_id_idx" ON "supplier_products"("product_id");

-- CreateIndex
CREATE INDEX "supplier_products_barcode_idx" ON "supplier_products"("barcode");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_products_supplier_id_external_id_key" ON "supplier_products"("supplier_id", "external_id");

-- CreateIndex
CREATE INDEX "supplier_variants_barcode_idx" ON "supplier_variants"("barcode");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_variants_supplier_product_id_external_id_key" ON "supplier_variants"("supplier_product_id", "external_id");

-- CreateIndex
CREATE INDEX "supplier_offers_product_variant_id_active_idx" ON "supplier_offers"("product_variant_id", "active");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_offers_supplier_variant_id_product_variant_id_key" ON "supplier_offers"("supplier_variant_id", "product_variant_id");

-- CreateIndex
CREATE INDEX "supplier_price_calcs_offer_id_created_at_idx" ON "supplier_price_calcs"("offer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "supplier_fx_rates_currency_fetched_at_idx" ON "supplier_fx_rates"("currency", "fetched_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_category_maps_supplier_id_external_category_key" ON "supplier_category_maps"("supplier_id", "external_category");

-- CreateIndex
CREATE INDEX "supplier_duplicates_state_idx" ON "supplier_duplicates"("state");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_duplicates_supplier_product_id_candidate_product_i_key" ON "supplier_duplicates"("supplier_product_id", "candidate_product_id");

-- CreateIndex
CREATE INDEX "supplier_sync_jobs_status_run_after_idx" ON "supplier_sync_jobs"("status", "run_after");

-- CreateIndex
CREATE INDEX "supplier_sync_jobs_supplier_id_kind_status_idx" ON "supplier_sync_jobs"("supplier_id", "kind", "status");

-- CreateIndex
CREATE INDEX "supplier_sync_events_supplier_id_created_at_idx" ON "supplier_sync_events"("supplier_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "supplier_sync_events_level_created_at_idx" ON "supplier_sync_events"("level", "created_at" DESC);

-- CreateIndex
CREATE INDEX "supplier_orders_status_idx" ON "supplier_orders"("status");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_orders_order_id_supplier_id_key" ON "supplier_orders"("order_id", "supplier_id");

-- AddForeignKey
ALTER TABLE "supplier_products" ADD CONSTRAINT "supplier_products_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_variants" ADD CONSTRAINT "supplier_variants_supplier_product_id_fkey" FOREIGN KEY ("supplier_product_id") REFERENCES "supplier_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_offers" ADD CONSTRAINT "supplier_offers_supplier_variant_id_fkey" FOREIGN KEY ("supplier_variant_id") REFERENCES "supplier_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_price_calcs" ADD CONSTRAINT "supplier_price_calcs_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "supplier_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_category_maps" ADD CONSTRAINT "supplier_category_maps_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_duplicates" ADD CONSTRAINT "supplier_duplicates_supplier_product_id_fkey" FOREIGN KEY ("supplier_product_id") REFERENCES "supplier_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_sync_jobs" ADD CONSTRAINT "supplier_sync_jobs_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

