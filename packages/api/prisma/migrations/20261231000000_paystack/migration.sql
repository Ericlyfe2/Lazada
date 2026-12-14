-- Paystack as an online payment provider, and what a customer was charged when it was not US dollars.
-- Additive: no existing row changes.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'PAYSTACK';
ALTER TYPE "PaymentProvider" ADD VALUE IF NOT EXISTS 'PAYSTACK';

ALTER TABLE "payment_attempts"
  ADD COLUMN "charge_minor" BIGINT,
  ADD COLUMN "charge_currency" TEXT,
  ADD COLUMN "charge_rate_scaled" BIGINT;
