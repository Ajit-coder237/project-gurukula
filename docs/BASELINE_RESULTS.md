# Baseline Verification

**Status:** Not yet executed in a local development environment  
**Review date:** 2026-12-01  
**Branch:** `docs/repository-review-roadmap`

This document deliberately records the verification status honestly. Repository source was inspected through GitHub, but no package installation, build, lint, type-check, unit test, database migration, or service startup was run in this environment.

## Commands to run locally

Run from the repository root after confirming the supported Node.js and pnpm versions:

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm exec turbo run lint
pnpm exec turbo run test
pnpm exec turbo run build
```

The root package scripts and lockfile should be checked before relying on these exact commands. The inspected web package currently declares:
- `build`: `next build`
- `test`: `vitest run`
- `lint`: `next lint`

The repository's workspace and Turbo configuration define build, test, and lint tasks. A root `package.json` and committed lockfile were not confirmed in the reviewed file set; verify their presence before running a frozen install.

## Database and service checks

After configuring environment variables and Docker:

```bash
docker compose config
docker compose up -d
pnpm --filter @tutoros/db exec prisma validate
pnpm --filter @tutoros/db exec prisma generate
```

Inspect the actual Prisma package scripts and migration setup before attempting migrations. Do not use a destructive database reset against data that matters.

Start the web and animation services using their documented scripts, then verify health/readiness endpoints and a complete authenticated course → material → lesson workflow.

## Known verification blockers / questions

1. Confirm root package manifest, package manager version, and lockfile are committed.
2. Confirm Prisma migration history exists and can initialize a clean PostgreSQL database with pgvector.
3. Confirm all required environment variables are documented and no secrets are committed.
4. Confirm the Clerk integration works with the installed Clerk version.
5. Confirm the Python service's dependency installation and Manim system dependencies.
6. Confirm the existing unit tests execute under the documented commands.
7. Add integration and end-to-end tests for authentication, ownership, ingestion, retrieval, quiz generation, and animation.

## Results

| Check | Result |
|---|---|
| Static source inspection | Completed |
| Dependency installation | Not run |
| Type-check | Not run |
| Lint | Not run |
| Unit tests | Not run |
| Production build | Not run |
| Prisma validation/generation | Not run |
| Database migration | Not run |
| Web service startup | Not run |
| Animation service startup | Not run |

Update this table only with observed command output. Do not mark checks successful based on source inspection alone.
