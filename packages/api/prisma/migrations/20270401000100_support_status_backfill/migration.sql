-- Separate from the previous migration: a new enum value can only be used once its transaction has committed.
UPDATE "support_tickets" SET "status" = 'WAITING_CUSTOMER' WHERE "status" = 'ANSWERED';
UPDATE "support_tickets" SET "last_activity_at" = "updated_at";
