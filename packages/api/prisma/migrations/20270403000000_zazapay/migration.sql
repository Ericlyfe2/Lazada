-- Add ZazaPay (USDT or USDC) as a payment method and provider. Additive only: no column or data is changed.
-- ADD VALUE IF NOT EXISTS is idempotent, so re-running is safe.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'ZAZAPAY';
ALTER TYPE "PaymentProvider" ADD VALUE IF NOT EXISTS 'ZAZAPAY';
