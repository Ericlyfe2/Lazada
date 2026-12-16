-- Add USDT (TRC-20) as a payment method and provider. Additive only: no column or data is changed.
-- ADD VALUE IF NOT EXISTS is idempotent, so re-running is safe.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'USDT_TRC20';
ALTER TYPE "PaymentProvider" ADD VALUE IF NOT EXISTS 'USDT_TRC20';
