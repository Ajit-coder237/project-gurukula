# Database bootstrap and migration status

Last reviewed: 2026-12-07

## Clean-install migration baseline

The migration history now includes `20261205120000_complete_schema_baseline`. It was generated from the canonical `packages/db/prisma/schema.prisma` and creates the complete application schema: enums, tables, indexes, and foreign keys.

The baseline uses guarded/idempotent DDL because the older migrations preceding it already create a subset of objects. It intentionally leaves `QuizAttempt.selfReportedConfidence` to the following historical migration, `20261205130000_quiz_self_reported_confidence`, which also installs the database CHECK constraint.

Previously existing migration files were preserved; do not edit a migration after it has been applied to a shared environment.

## Clean-install verification

A fresh disposable PostgreSQL 16 database was provisioned on 2026-12-05 from the connected Windows machine through WSL:

1. Install the pgvector extension package on the PostgreSQL host.
2. Create a new empty database and grant ownership to the migration/application role.
3. As a database administrator, install the extension once: `CREATE EXTENSION IF NOT EXISTS vector;`. The Ubuntu PostgreSQL package used in local verification requires a superuser for this operation.
4. Set `DATABASE_URL` to the new database.
5. Run `pnpm --filter @tutoros/db exec prisma migrate deploy`.

The original five-migration baseline applied successfully using `prisma migrate deploy`; subsequent additive classroom migrations are verified by the current CI clean-install job. The database was not initialized with `prisma db push` for the original clean-install test.

## CI verification model

CI starts with its disposable `tutoros_ci` PostgreSQL 16 + pgvector service database empty. The workflow now runs `prisma migrate deploy` first, then `prisma db push --skip-generate` as a schema-synchronization check, followed by unit/route and live integration tests against that same database.

Local verification also used a separate `tutoros_clean_ci` database to keep the clean-install migration test independent from the `tutoros_ci` database used for the original `db push` integration run. All PostgreSQL integration runners passed against the migration-created schema in the current CI workflow.

This keeps two guarantees visible:

- Current-model integration behavior is tested against a real PostgreSQL 16 + pgvector engine.
- The committed migration history can provision a clean database without relying on `prisma db push`.

## Existing-database adoption

The clean-install path is verified. Existing-database adoption still requires a staging clone of each real migration-history shape before production rollout.

**Important ordering caveat:** the new baseline is timestamped immediately before the historical confidence migration. A database that has already recorded the confidence migration must not blindly apply the earlier baseline out of order. If the existing schema already matches the complete baseline, a DBA may mark the baseline as applied with `prisma migrate resolve --applied 20261205120000_complete_schema_baseline` after the schema audit. If it does not match, prepare a forward repair migration after the database's latest applied migration instead. Do not mark a migration as applied until every object it creates is verified to exist.

For a database created with `db push` and no reliable migration ledger, reconcile each historical migration against the actual schema before using `migrate resolve --applied`; the command records history but does not execute SQL. Never mark all migrations applied just to silence a pending-migration warning.

Before adoption:

1. Take and verify a restorable database backup.
2. Inspect `_prisma_migrations`, applied migration checksums, existing tables, columns, indexes, foreign keys, and the confidence CHECK constraint.
3. Confirm which historical migrations are already recorded as applied. Never edit or delete those migration files to make the new baseline fit.
4. Test the pending baseline against a clone containing representative data and the same migration ledger.
5. Run `prisma migrate status` and `prisma migrate deploy` on the clone; verify the application can read existing rows and that no duplicate objects or data changes occur.
6. Document a rollback/restore plan and the exact migration commands before production rollout.

The baseline uses `IF NOT EXISTS` and guarded foreign-key/type creation so that objects already created by earlier migration steps are not recreated. That is not a substitute for validating an actual legacy database: it does not repair arbitrary missing columns or reconcile unknown schema drift.

## Existing-database adoption rehearsal (2026-12-07)

A local rehearsal was completed for the legacy shape created by `prisma db push` with no `_prisma_migrations` table. This was a synthetic CI fixture, not a production or customer database:

1. Inspected `tutoros_ci` on the local PostgreSQL 16.15 cluster. It had the 20 current application tables, pgvector, no Prisma migration ledger, and zero estimated application rows.
2. Created a separate PostgreSQL 16.15 cluster listening only on `127.0.0.1:55432`, then copied the fixture with `pg_dump`/`pg_restore`. The original `tutoros_ci` database was not modified.
3. Added synthetic user, course, material, lesson, quiz, and quiz-attempt records only to the isolated clone.
4. Ran `prisma migrate diff --from-url ... --to-schema-datamodel prisma/schema.prisma`; it reported an empty schema diff. Separately inspected migration-only objects because Prisma schema diff does not represent every custom SQL object.
5. Found the historical `Chunk_content_fts_idx` full-text index missing from the db-push-shaped fixture. Replayed the idempotent historical migrations through the complete schema baseline on the clone. The upload metadata columns, ingestion-job table/indexes, pgvector extension, and confidence column/check constraint were verified; the missing full-text index was created by the historical upload-metadata migration.
6. Only after reconciling those objects, ran `prisma migrate resolve --applied` for all five historical migration IDs in chronological order.
7. Ran `prisma migrate status` (all five applied), `prisma migrate deploy` (no pending migrations), and a second Prisma schema diff (empty). Verified the synthetic records and confidence value remained present, and confirmed both the confidence CHECK constraint and full-text index exist.

This demonstrates one no-ledger, db-push-shaped adoption path. It does **not** prove that an arbitrary deployment database has the same schema, migration history, extensions, permissions, or data. A production-like rehearsal still requires a restorable clone of the actual target database, representative migration-ledger history, data-integrity checks, and a reviewed restore/rollback plan. Do not apply the result of this synthetic rehearsal directly to production.

## Integration-test safety

The PostgreSQL integration runners require `ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1`. The assessment and classroom-event runners also refuse to run unless the database name clearly contains `ci` or `test`. Never point these commands at a shared, staging, or production database.

The live integration tests verify:

- Ingestion queue claims, lease recovery, ownership, completion, and terminal failure behavior.
- Quiz attempts and topic mastery are persisted atomically.
- Concurrent confidence reflections for the same attempt have exactly one winner.
- The database rejects confidence values outside the supported 1–5 range.
- Classroom event writers allocate contiguous per-session sequence numbers under concurrent transactions, enforce command idempotency, and replay ordered pages.

## Classroom schema adoption rehearsal (2026-12-07)

A second rehearsal included the six-migration history after the Gurukula World classroom schema was added. It used only the local, loopback-bound PostgreSQL 16.15 test cluster; no production or shared database was used.

1. Cloned the local `tutoros_classroom_ci` fixture into `tutoros_classroom_adoption_rehearsal_20261207`. The source database was left untouched.
2. Added synthetic user, course, lesson, classroom-session, and host-participant records only to the clone.
3. Created a custom-format `pg_dump` backup and restored it into a separate `tutoros_classroom_restore_check_20261207` database. The restored copy retained the synthetic rows, classroom constraints, pgvector extension, and indexes.
4. Audited the six migration IDs and their SQL-only objects. The source fixture's ledger reported all six migrations applied and Prisma's schema diff was empty, but the custom `Chunk_content_fts_idx` GIN full-text index was absent. `migrate status` and Prisma schema diff do not validate arbitrary custom SQL objects that are outside the Prisma data model.
5. Recreated the exact historical `Chunk_content_fts_idx` definition on the rehearsal clone and verified it alongside the course-material indexes, durable-ingestion indexes/table, confidence CHECK constraint, classroom CHECK constraints, one-host partial unique index, foreign keys, and pgvector extension.
6. Dropped `_prisma_migrations` **only on the rehearsal clone** to simulate an existing schema without a migration ledger. After the object audit and backup/restore check, marked the six known migration IDs applied in chronological order with `prisma migrate resolve --applied`.
7. Ran `prisma migrate status` (six migrations found; schema up to date), `prisma migrate deploy` (no pending migrations), and `prisma migrate diff` (empty). Re-ran the row/object audit; all synthetic records and migration-only objects remained present.

This rehearsal demonstrates one local, synthetic, no-ledger adoption path and a successful backup restore. It also exposed why migration-ledger status alone is insufficient: custom SQL objects must be independently inventoried and checked. The missing index was repaired only in the clone; the source fixture was not changed.

This is **not** a production-like rehearsal of a real deployment database. Before production rollout, repeat the procedure using a restorable clone of the actual target database, its real migration ledger/checksums, representative data volume, deployment-specific roles/extensions/permissions, and an approved restore/rollback window. Never copy the `migrate resolve` commands from this synthetic run directly to production.

### Follow-up: seventh migration and final adoption rehearsal (2026-12-07)

The six-migration clean-install check revealed that `20261202190000_course_material_upload_metadata` runs before `20261205120000_complete_schema_baseline`. Its guarded `Chunk` index block correctly skips when the table does not yet exist, but no later migration originally recreated the full-text index. Added the forward-only migration `20261207190000_restore_chunk_full_text_index`, using `CREATE INDEX CONCURRENTLY IF NOT EXISTS` after the baseline.

- Applied all seven migrations to a new empty PostgreSQL 16.15 database, `tutoros_classroom_clean_20261207`. Prisma reported all migrations applied and schema up to date; the full-text index definition was verified in `pg_indexes`; the Prisma schema diff was empty.
- Cloned the original six-migration `tutoros_classroom_ci` fixture into `tutoros_classroom_adoption_forward_20261207`; it contained the classroom schema and synthetic user/course/lesson/classroom/participant records but lacked `Chunk_content_fts_idx`. A custom-format `pg_dump` was restored into `tutoros_classroom_restore_forward_20261207`; the restore retained the synthetic rows and all pre-existing migration-only indexes, CHECK constraints, and pgvector extension.
- Dropped `_prisma_migrations` only in the forward-adoption clone, after backup/restore and the custom-object audit. Marked the six existing migration IDs applied in chronological order, then ran `prisma migrate deploy`; it applied the seventh forward migration and created the missing full-text index. `migrate status` reported seven migrations and an up-to-date schema; a second `migrate deploy` reported no pending migrations; Prisma schema diff was empty; the final row/object audit passed. The source CI database was not modified.

The original `tutoros_classroom_ci` source database was never modified. This is still a local synthetic rehearsal, not a production-target rehearsal; repeat against a restorable clone of the actual deployment database before rollout.

### Classroom event log migration (2026-12-07)

Added `20261207200000_classroom_event_log` as a forward-only additive migration. It introduces the `ClassroomEventKind` enum, `ClassroomSession.lastEventSequence`, and the append-only `ClassroomEvent` table. The database enforces a nonnegative session sequence counter, positive event sequences, unique per-session sequence numbers, unique per-session idempotency keys, and a composite foreign key proving that each authoring participant belongs to the same session as the event. No existing session or learning record is rewritten; existing sessions begin at sequence zero.

The CI workflow now runs a PostgreSQL integration test against its disposable `tutoros_ci` database. It concurrently appends 16 events to one session with serializable transactions/retries, verifies a contiguous sequence from 1 through 16, checks that public actor identity matches the participant roster identity, rejects cross-session event actors and negative sequence counters, replays a bounded ordered page, and retries one command to verify the original event is returned without a second row or sequence increment. The runner refuses databases whose name does not clearly identify them as CI/test and requires `ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1`.

The migration has not been applied to a deployment database. Before rollout, include this eighth migration in the production-like staging-clone adoption rehearsal and independently verify its table, enum, indexes, foreign keys, sequence counter, and idempotency constraints.
