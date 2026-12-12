-- Stripe (card and stablecoin) as an online payment provider. Additive: no existing row changes.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'STRIPE';
ALTER TYPE "PaymentProvider" ADD VALUE IF NOT EXISTS 'STRIPE';

-- The address of the provider-hosted payment page the customer is sent to.
ALTER TABLE "payment_attempts" ADD COLUMN "redirect_url" TEXT;
