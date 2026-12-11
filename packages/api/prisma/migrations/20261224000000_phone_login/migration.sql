-- Additive only: one nullable column and its unique index.
ALTER TABLE "users" ADD COLUMN "phone_key" TEXT;

-- Existing profile numbers that are already valid become sign-in numbers; the oldest account keeps a shared number.
UPDATE "users" u SET "phone_key" = b.k
FROM (
  SELECT id, k, row_number() OVER (PARTITION BY k ORDER BY created_at, id) AS rn
  FROM (
    SELECT id, created_at,
      CASE
        WHEN regexp_replace(phone, '[ ().-]', '', 'g') ~ '^\+[1-9][0-9]{7,14}$' THEN regexp_replace(phone, '[ ().-]', '', 'g')
        WHEN regexp_replace(phone, '[ ().-]', '', 'g') ~ '^0[0-9]{9}$' THEN '+233' || substr(regexp_replace(phone, '[ ().-]', '', 'g'), 2)
      END AS k
    FROM "users" WHERE phone IS NOT NULL
  ) a WHERE k IS NOT NULL
) b
WHERE u.id = b.id AND b.rn = 1;

CREATE UNIQUE INDEX "users_phone_key_key" ON "users"("phone_key");
