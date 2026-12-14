-- PayPal (wallet, card and crypto) as an online payment provider, and a number for every invoice.
-- Additive: no existing value changes.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'PAYPAL';
ALTER TYPE "PaymentProvider" ADD VALUE IF NOT EXISTS 'PAYPAL';

-- Set just before PayPal is asked to take the money.
ALTER TABLE "payment_attempts" ADD COLUMN "capture_started_at" TIMESTAMP(3);

-- Invoice numbers. Payments that already exist are numbered oldest order first; new ones continue from there.
LOCK TABLE "payments" IN SHARE ROW EXCLUSIVE MODE;
CREATE SEQUENCE "payments_invoice_no_seq" AS INTEGER;
ALTER TABLE "payments" ADD COLUMN "invoice_no" INTEGER;
UPDATE "payments" p SET "invoice_no" = n.rn
FROM (
  SELECT p2."order_id", ROW_NUMBER() OVER (ORDER BY o."placed_at", p2."order_id") AS rn
  FROM "payments" p2 JOIN "orders" o ON o."id" = p2."order_id"
) n
WHERE n."order_id" = p."order_id";
SELECT setval('"payments_invoice_no_seq"', COALESCE((SELECT MAX("invoice_no") FROM "payments"), 0) + 1, false);
ALTER TABLE "payments" ALTER COLUMN "invoice_no" SET DEFAULT nextval('"payments_invoice_no_seq"');
ALTER TABLE "payments" ALTER COLUMN "invoice_no" SET NOT NULL;
ALTER SEQUENCE "payments_invoice_no_seq" OWNED BY "payments"."invoice_no";
CREATE UNIQUE INDEX "payments_invoice_no_key" ON "payments"("invoice_no");
