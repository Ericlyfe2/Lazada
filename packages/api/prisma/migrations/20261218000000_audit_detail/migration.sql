-- Adds who (role), what record and what it was before to the admin log. All nullable: older rows stay as
-- they are, and the previous release keeps working while this is applied.
ALTER TABLE "admin_actions"
  ADD COLUMN "actor_role" TEXT,
  ADD COLUMN "entity_type" TEXT,
  ADD COLUMN "entity_id" TEXT,
  ADD COLUMN "before" JSONB;
