-- Profile fields captured by the shop (Neon Auth still owns credentials, tokens and sessions).
ALTER TABLE "users"
  ADD COLUMN "first_name" TEXT,
  ADD COLUMN "last_name" TEXT,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "last_login_at" TIMESTAMP(3);
