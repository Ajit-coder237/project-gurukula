# Database bootstrap and migration status

Last reviewed: 2026-12-05

## Current verified CI setup

The CI workflow starts an ephemeral `pgvector/pgvector:pg16` service and uses a database named `tutoros_ci`.

1. Generate the Prisma Client.
2. Initialize the disposable database from the current Prisma data model with `prisma db push --skip-generate`.
3. Run the workspace unit/route tests.
4. Run the ingestion queue PostgreSQL integration runner.
5. Run the assessment/mastery PostgreSQL integration runner.
6. Build the production applications and packages.

The integration runners require `ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1`. The assessment runner also refuses to run unless the database name clearly contains `ci` or `test`. Never point these commands at a shared, staging, or production database.

## What the integration tests prove

- PostgreSQL 16 with pgvector can host the current Prisma model.
- Ingestion queue claims, lease recovery, ownership, completion, and terminal failure behavior work against a real PostgreSQL engine.
- Quiz attempts and topic mastery can be persisted atomically.
- Concurrent confidence reflections for the same attempt have exactly one winner.
- The database rejects confidence values outside the supported 1–5 range.
- Unit/route tests and production build pass in the same CI run.

## Important limitation: no complete migration baseline yet

The migration history is not currently a reproducible clean-install history:

- `20260402000000_init` only installs the pgvector extension; it does not create the application tables.
- Later migrations assume or conditionally modify tables that were historically created separately.
- CI therefore uses `prisma db push` only on its disposable database to create the current model before running integration tests.

Consequently, a green CI run does **not** prove that a brand-new environment can be provisioned using only `prisma migrate deploy`. BASE-02 remains open.

## Safe baseline work still required

1. Identify the canonical schema for a clean installation, including pgvector, all enums/tables/indexes/relations, and migration-only constraints such as the quiz confidence check.
2. Generate and review a complete baseline SQL migration from that canonical schema.
3. Verify the full migration chain against an empty PostgreSQL 16 + pgvector database using `prisma migrate deploy`.
4. Separately test an existing-database adoption procedure. Inspect its actual schema and `_prisma_migrations` history before deciding whether/how to baseline it.
5. Document backup, rollback, and deployment order before using the new baseline outside disposable environments.

Do not simply add a create-all-tables migration and run it against an existing database: that can conflict with tables that already exist. Do not mark BASE-02 complete until both clean-install and existing-database adoption paths have been tested.
