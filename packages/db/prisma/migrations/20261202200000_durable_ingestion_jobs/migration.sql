-- Durable PostgreSQL-backed curriculum ingestion queue.
-- The base schema is currently provisioned separately in some deployments,
-- so the foreign key is added only when CourseMaterial already exists.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type WHERE typname = 'IngestionJobStatus'
  ) THEN
    CREATE TYPE "IngestionJobStatus" AS ENUM (
      'QUEUED',
      'PROCESSING',
      'COMPLETED',
      'FAILED'
    );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "IngestionJob" (
  "id" TEXT NOT NULL,
  "materialId" TEXT NOT NULL,
  "status" "IngestionJobStatus" NOT NULL DEFAULT 'QUEUED',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 4,
  "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" TEXT,
  "lastError" TEXT,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "IngestionJob_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF
    to_regclass('"CourseMaterial"') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conname = 'IngestionJob_materialId_fkey'
        AND conrelid = to_regclass('"IngestionJob"')
    )
  THEN
    ALTER TABLE "IngestionJob"
      ADD CONSTRAINT "IngestionJob_materialId_fkey"
      FOREIGN KEY ("materialId") REFERENCES "CourseMaterial"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS "IngestionJob_materialId_key"
  ON "IngestionJob" ("materialId");
CREATE INDEX IF NOT EXISTS "IngestionJob_status_runAt_createdAt_idx"
  ON "IngestionJob" ("status", "runAt", "createdAt");
CREATE INDEX IF NOT EXISTS "IngestionJob_status_lockedAt_idx"
  ON "IngestionJob" ("status", "lockedAt");
