-- Additive only: new columns, indexes, one enum value and the categories the catalogue targets need.
ALTER TYPE "SupplierProductStatus" ADD VALUE IF NOT EXISTS 'REJECTED';

ALTER TABLE "products" ADD COLUMN "model" TEXT, ADD COLUMN "specs" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "product_images" ADD COLUMN "thumb_url" TEXT, ADD COLUMN "width" INTEGER, ADD COLUMN "height" INTEGER;
ALTER TABLE "orders" ADD COLUMN "display_total_minor" BIGINT;

CREATE INDEX "products_status_created_at_idx" ON "products"("status", "created_at" DESC);
CREATE INDEX "products_status_price_minor_idx" ON "products"("status", "price_minor");
CREATE INDEX "products_status_brand_idx" ON "products"("status", "brand");
CREATE INDEX "products_seller_id_status_idx" ON "products"("seller_id", "status");

INSERT INTO "categories" ("id", "name", "slug", "sort")
SELECT gen_random_uuid()::text, v.name, v.slug, v.sort
FROM (VALUES
  ('Electronics', 'electronics', 100),
  ('Computers', 'computers', 101),
  ('Shoes', 'shoes', 102),
  ('Furniture & Decor', 'furniture-decor', 103),
  ('Baby & Children', 'baby-children', 104),
  ('Watches & Jewellery', 'watches-jewellery', 105),
  ('Automotive', 'automotive', 106),
  ('Other', 'other', 107)
) AS v(name, slug, sort)
ON CONFLICT ("slug") DO NOTHING;
