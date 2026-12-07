-- Sign-in moved to Neon Auth. Additive only: old accounts and orders are kept.
ALTER TABLE "users" ADD COLUMN "auth_id" TEXT;
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;
CREATE UNIQUE INDEX "users_auth_id_key" ON "users"("auth_id");
