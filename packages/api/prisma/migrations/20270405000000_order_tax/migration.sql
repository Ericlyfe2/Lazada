-- Additive. Orders placed before this keep a tax of zero, so their totals still add up.
ALTER TABLE "orders" ADD COLUMN "tax_minor" BIGINT NOT NULL DEFAULT 0;
ALTER TYPE "LedgerEntryType" ADD VALUE 'TAX';
