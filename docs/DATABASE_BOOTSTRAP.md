# Database bootstrap and migration status

Last reviewed: 2026-12-05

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

All five migrations applied successfully using `prisma migrate deploy`; the database was not initialized with `prisma db push` for this clean-install test.

## CI verification model

CI starts with its disposable `tutoros_ci` PostgreSQL 16 + pgvector service database empty. The workflow now runs `prisma migrate deploy` first, then `prisma db push --skip-generate` as a schema-synchronization check, followed by unit/route and live integration tests against that same database.

Local verification also used a separate `tutoros_clean_ci` database to keep the clean-install migration test independent from the `tutoros_ci` database used for the original `db push` integration run. Both integration runners passed against the migration-created schema as well.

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

The PostgreSQL integration runners require `ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1`. The assessment runner also refuses to run unless the database name clearly contains `ci` or `test`. Never point these commands at a shared, staging, or production database.

The live integration tests verify:

- Ingestion queue claims, lease recovery, ownership, completion, and terminal failure behavior.
- Quiz attempts and topic mastery are persisted atomically.
- Concurrent confidence reflections for the same attempt have exactly one winner.
- The database rejects confidence values outside the supported 1–5 range.
