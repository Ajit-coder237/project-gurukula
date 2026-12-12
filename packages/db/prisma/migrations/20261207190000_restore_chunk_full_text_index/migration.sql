-- The original upload-metadata migration runs before the complete schema
-- baseline. On a clean install, its guarded Chunk index block therefore skips
-- this index because the Chunk table does not exist yet. Create it after the
-- baseline so both fresh installs and existing deployments converge.
--
-- CONCURRENTLY avoids blocking normal writes while the index is built on a
-- populated deployment database. This statement must remain outside an
-- explicit transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Chunk_content_fts_idx"
ON "Chunk" USING GIN (to_tsvector('simple', "content"));
