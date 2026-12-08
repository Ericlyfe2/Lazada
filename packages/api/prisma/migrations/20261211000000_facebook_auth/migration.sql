-- Facebook Login is handled by our own API (Managed Better Auth does not offer Facebook).
-- Accounts are keyed by the server-verified Facebook user id; no duplicate users are created.
ALTER TABLE "users" ADD COLUMN "facebook_id" TEXT;
CREATE UNIQUE INDEX "users_facebook_id_key" ON "users"("facebook_id");
