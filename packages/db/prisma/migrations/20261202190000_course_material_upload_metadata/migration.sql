-- Upload metadata is nullable so existing course materials remain compatible.
ALTER TABLE IF EXISTS "CourseMaterial"
  ADD COLUMN IF NOT EXISTS "fileSize" INTEGER,
  ADD COLUMN IF NOT EXISTS "sha256" TEXT,
  ADD COLUMN IF NOT EXISTS "ingestionError" TEXT;
ALTER TABLE IF EXISTS "Chunk"
  ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT TRUE;

-- Indexes are guarded because this repository's original init migration only
-- installs pgvector; existing deployments may have synchronized model tables
-- with Prisma db push before adopting a complete migration baseline.
DO $$
BEGIN
  IF to_regclass('"CourseMaterial"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS "CourseMaterial_courseId_sha256_idx"
      ON "CourseMaterial" ("courseId", "sha256");
  END IF;

  IF to_regclass('"Chunk"') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS "Chunk_materialId_ordinal_idx"
      ON "Chunk" ("materialId", "ordinal");
    CREATE INDEX IF NOT EXISTS "Chunk_materialId_isActive_idx"
      ON "Chunk" ("materialId", "isActive");
    CREATE INDEX IF NOT EXISTS "Chunk_content_fts_idx"
      ON "Chunk" USING GIN (to_tsvector('simple', "content"));
  END IF;

END
$$;
