-- Staff roles on top of the existing is_admin flag. Existing admins become super admins.

CREATE TYPE "AdminRole" AS ENUM (
  'SUPER_ADMIN',
  'SHOP_MANAGER',
  'PRODUCT_MANAGER',
  'ORDER_MANAGER',
  'FINANCE_MANAGER',
  'SUPPORT_AGENT',
  'MARKETING_MANAGER'
);

ALTER TABLE "users" ADD COLUMN "admin_role" "AdminRole";

UPDATE "users" SET "admin_role" = 'SUPER_ADMIN' WHERE "is_admin" = true;

-- Access and a role always travel together; the API also enforces this, but the database should not
-- be able to hold a half-configured staff account.
ALTER TABLE "users" ADD CONSTRAINT "users_admin_role_check"
  CHECK (("is_admin" AND "admin_role" IS NOT NULL) OR (NOT "is_admin" AND "admin_role" IS NULL));
