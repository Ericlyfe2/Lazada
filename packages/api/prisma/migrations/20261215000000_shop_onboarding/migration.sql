-- Shop application details and rejection. Additive.
ALTER TYPE "SellerStatus" ADD VALUE 'REJECTED';
ALTER TABLE "sellers"
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "description" TEXT,
  ADD COLUMN "category" TEXT,
  ADD COLUMN "address" TEXT,
  ADD COLUMN "return_policy" TEXT,
  ADD COLUMN "status_reason" TEXT;
