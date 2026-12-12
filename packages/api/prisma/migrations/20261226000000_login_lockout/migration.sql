-- Per-account sign-in throttle. Additive: two columns with safe defaults, no existing row is rewritten.
ALTER TABLE "users"
  ADD COLUMN "failed_login_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "login_locked_until" TIMESTAMP(3);
