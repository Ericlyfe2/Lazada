-- What each product photo looks like, for search by photo. Additive only: a new, empty table, filled by the image index job.
CREATE TABLE "photo_vectors" (
    "url" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "vector" BYTEA,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "indexed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_vectors_pkey" PRIMARY KEY ("url")
);
