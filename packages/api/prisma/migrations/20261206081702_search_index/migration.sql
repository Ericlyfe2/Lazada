CREATE INDEX IF NOT EXISTS "products_title_fts_idx" ON "products" USING GIN (to_tsvector('simple', "title"));
