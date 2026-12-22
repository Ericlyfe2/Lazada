-- The cart an unpaid online order was made from. Its items stay in that cart until the order is paid. Additive only:
-- orders placed before this have no cart and behave as they always did.
ALTER TABLE "orders" ADD COLUMN "cart_id" TEXT;
CREATE INDEX "orders_cart_id_idx" ON "orders"("cart_id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
