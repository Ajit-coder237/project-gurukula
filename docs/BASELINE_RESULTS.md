# Baseline Verification

**Status:** Initial Windows verification completed; build and test failures reproduced  
**Review date:** 2026-12-01  
**Branch:** `docs/repository-review-roadmap`

## Results from the developer's Windows environment

The developer ran the commands from PowerShell in the repository root.

| Check | Observed result |
|---|---|
| `pnpm install` | **Passed** — 520 packages installed; completed in 3m 26.2s |
| `pnpm exec turbo run build` | **Failed** — `packages/ui/tsconfig.json` TS5069: `emitDeclarationOnly` requires `declaration` or `composite` |
| `pnpm exec turbo run test` | **Failed** — Vitest found no test files in `@tutoros/ui`, `@tutoros/types`, and `@tutoros/config`; these tasks exited with code 1 |

### Dependency warnings observed

- Next.js `15.0.0` is reported deprecated by pnpm.
- Several deprecated transitive dependencies are present.
- OpenTelemetry packages declare a peer range below the installed `@opentelemetry/api@1.10.0`.
- tldraw and several Radix packages declare React 18 peer requirements, while the web app currently installs `react@19.0.0-rc-65a56d0e-20241020` and matching React DOM release candidate.

These are warnings, not proof of runtime failure. They should be resolved through a deliberate compatible dependency set rather than broad version upgrades.

## Fixes committed to this branch after reviewing the output

- Enabled TypeScript declaration generation in the five shared package tsconfigs (UI, config, types, AI, and DB), matching their existing `--emitDeclarationOnly` build scripts.
- Added initial Vitest coverage for the UI theme tokens, environment schema validation, and shared type contracts.

**Important:** These changes have been committed but have not yet been re-run in the developer's Windows environment. Do not consider the build or test suite passing until the commands are run again.

## Next verification commands

Run from the repository root:

```powershell
pnpm exec turbo run build
pnpm exec turbo run test
```

If either command fails, provide the complete output. The next likely issues may be in packages not reached during the initial failed build/test runs.

## Database and service checks

After configuring environment variables and Docker:

```powershell
docker compose config
docker compose up -d
pnpm --filter @tutoros/db exec prisma validate
pnpm --filter @tutoros/db exec prisma generate
```

Inspect the actual Prisma migration setup before attempting migrations. Do not use a destructive database reset against data that matters.

## Still not verified

- Type-check independent of package builds
- Lint
- Full web application production build
- Prisma validation/generation and migrations
- Database connectivity
- Web service startup
- Animation service startup
- End-to-end authenticated student learning journey

Update this document only with observed command output. Never mark checks successful based on source inspection alone.
