# TutorOS Implementation Backlog

This backlog translates the repository review into small, testable engineering tasks. Priorities: **P0** blocks safe core usage; **P1** completes core learning behavior; **P2** production hardening and polish.

## Foundation

- [x] **BASE-01 (P0):** Verify root manifest, pnpm version, lockfile, and workspace install. The pnpm 9.12.2 lockfile is tracked and `pnpm install --frozen-lockfile` passed on a clean GitHub Actions runner.
- [ ] **BASE-02 (P0):** Establish a complete, reproducible Prisma migration baseline and safe adoption plan. Added `20261205120000_complete_schema_baseline`, an additive schema-derived migration that preserves historical migration files. Verified the seven-migration clean-install path on PostgreSQL 16 + pgvector, including a forward fix for the full-text index that the earlier guarded migration skipped before the baseline created `Chunk`. Two isolated no-ledger rehearsals now cover the legacy schema and the classroom schema; the latter includes a verified `pg_dump`/`pg_restore`, synthetic data, a forward migration restoring the missing custom full-text index on the clone, six ordered `migrate resolve` operations followed by `migrate deploy` for the seventh forward migration, `migrate status`, `migrate deploy` (no pending migrations), and an empty Prisma schema diff. The source CI database was not modified. A production-like clone of the actual deployment database, its real migration history/data, and deployment-specific permissions is still required before rollout. See `docs/DATABASE_BOOTSTRAP.md`.
- [x] **BASE-03 (P1):** Add GitHub Actions CI for clean dependency installation, Prisma Client generation, clean PostgreSQL migration deployment, schema synchronization, workspace tests, live ingestion and assessment integration tests, and production build. The Next.js production build also runs its lint/type validation; the workflow runs on pushes and pull requests targeting `master`.

## Authentication and data isolation

- [x] **AUTH-01 (P0):** Add a shared Clerk-to-database user resolver.
- [x] **AUTH-02 (P0):** Require authentication and assign new courses to the signed-in user.
- [x] **AUTH-03 (P0):** Enforce lesson ownership before accepting tutor messages.
- [x] **AUTH-04 (P0):** Enforce course ownership for retrieval and material ownership for ingestion.
- [x] **AUTH-05 (P0):** Restrict quiz creation and animation job creation to owned course/lesson resources.
- [x] **AUTH-06 (P0):** Audit all 16 API route modules and the application source tree for server actions; document the authenticated owner boundary for each route in `docs/SECURITY_ROUTE_INVENTORY.md`. Route-level regression tests verify anonymous and foreign-owner rejection across the API surface; AUTH-07 adds owner-success and missing-resource coverage.
- [x] **AUTH-07 (P0):** Expand the route matrix beyond anonymous/foreign-owner rejection. Added owner-success and missing-resource coverage across the original learning APIs and the five classroom route modules (create, read, join, leave, lifecycle). Classroom mutations also reject cross-origin or context-less requests before authentication/database work. The web suite passed 149/149 tests; the full workspace test pipeline passed across all six packages and the full workspace build completed all six package tasks on 2026-12-07. Provider, storage, and realtime boundaries are mocked in route tests; deployed multi-user authorization remains a separate release gate. See `docs/SECURITY_ROUTE_INVENTORY.md`.
- [ ] **AUTH-08 (P1):** Add Clerk webhook/synchronization strategy for account lifecycle and email changes. Acceptance: documented idempotent sync and deletion policy.

## Ingestion and retrieval

- [x] **ING-01 (P0):** Add authenticated file upload and object storage abstraction. Verified owner-scoped multipart uploads, MIME/signature checks, 10 MiB limit, SHA-256 duplicate detection, private S3-compatible storage, and a git-ignored local development adapter.
- [x] **ING-02 (P0):** Extract PDF, DOCX, PPTX, and TXT with page/slide provenance. Verified PDF page, PPTX slide-order, DOCX raw-text, UTF-8 TXT, malformed-file, ZIP-limit, and scanned-PDF rejection fixtures.
- [x] **ING-03 (P1):** Add a PostgreSQL-backed ingestion queue, atomic SKIP LOCKED claims, worker leases/heartbeats, bounded exponential retries, terminal failure metadata, and stale upload cleanup. An opt-in disposable-schema integration runner covers concurrent unique claims, empty-queue behavior, lease reclaim/ownership, completion, and exhausted-attempt failure. Verified on 2026-12-03 against disposable PostgreSQL 16 in WSL Ubuntu 24.04; all integration assertions passed and the generated schema was removed. The local cluster was restored to localhost-only listening and stopped after the test. Re-run against the deployment database before production rollout.
- [x] **RAG-01 (P0):** Generate and persist versioned embeddings for chunks. Stores text-embedding-3-small model name and 1,536-dimensional vectors; validates values before atomic chunk/vector replacement.
- [x] **RAG-02 (P0):** Implement pgvector cosine retrieval and course/material filters, with PostgreSQL full-text search as the lexical channel and bounded candidate lists.
- [ ] **RAG-03 (P1):** Run the reviewed benchmark against the weighted reciprocal-rank-fusion baseline; compare reranking using the same query set and report quality, latency, and cost. The evaluation runner is implemented; no scored human-reviewed production benchmark has been run yet.
- [ ] **RAG-04 (P1):** Complete a manually reviewed bilingual/course-query benchmark and publish Recall@K, Precision@K, MRR, and citation-source accuracy. An evaluation schema/template and executable runner are available.
- [x] **RAG-06 (P1):** Add offline, tested retrieval metric calculations and a read-only runner that evaluates the real course retriever against reviewed gold chunk/source labels.
- [x] **RAG-05 (P1):** Return stable document/page/slide/chunk citations in tutor responses and display source locations beside the tutor explanation.

## Tutor, assessment, and progress

- [x] **TUTOR-01 (P1):** Persist and load lesson conversation history. The lesson page restores the latest 40 student/tutor messages with source citations; the server supplies up to 12 bounded prior turns to the tutor model, scoped to the authenticated lesson. Unit tests cover role mapping, chronological order, history limits, message truncation, and exclusion of system/tool records.
- [x] **TUTOR-02 (P1):** Validate structured tutor responses before persistence; detect provider refusals; bound provider requests to 45 seconds with one retry; map timeout, configuration, provider, refusal, and malformed-output failures to safe HTTP responses. Added unit tests for valid/invalid output, refusal detection, and timeout classification.
- [ ] **TUTOR-03 (P1):** Ensure tutor answers are grounded in retrieved course context and explicitly disclose insufficient evidence. The tutor now treats uploaded chunks as untrusted evidence (not instructions), and a deterministic notice is added when retrieval returns zero chunks. Still needs a validated relevance/sufficiency gate for unrelated low-confidence chunks and a reviewed benchmark before completion.
- [x] **QUIZ-01 (P1):** Add an explicit student-facing quiz allow-list projection. It returns only question ID, prompt, type, options, and order while stripping answer keys, grading explanations, and server-only quiz metadata. Unit tests verify secret fields remain absent even when present on the source record.
- [x] **QUIZ-02 (P1):** Implement server-side grading and quiz-attempt persistence. Added strict canonical answer-key schemas for MCQ/short-answer questions, deterministic server-side grading, owner-scoped attempt creation, and a recent-score history endpoint. Unit/route tests cover schema, grading, auth/ownership, persistence calls, and history scoping; a disposable PostgreSQL 16 integration now verifies real attempt persistence and transaction behavior in CI. See `docs/QUIZ_ASSESSMENT.md`. Short answers intentionally use normalized exact matching, not semantic AI grading.
- [ ] **MAST-01 (P1):** Replace fixed mastery increments with assessment- and interaction-based evidence. Verified quiz outcomes update topic confidence in the attempt transaction; an explicit post-quiz 1–5 confidence reflection is stored on the attempt and contributes a lower-weight, separate mastery signal. Disposable PostgreSQL CI now verifies atomic assessment/mastery persistence and the one-reflection concurrency invariant. Tutor-message activity alone still does not award mastery; broader, validated interaction evidence remains before completion.
- [ ] **MAST-02 (P2):** Add mastery transition tests and transparent recommendation rules.

## Interactive tools

- [x] **BOARD-01 (P1):** Implement a typed, versioned whiteboard command interpreter. Verified with the version 1 Zod contract and native tldraw text/geo/arrow shape mapping.
- [x] **BOARD-02 (P1):** Persist/replay whiteboard state and test malformed/unknown commands. Verified with authenticated lesson-scoped event APIs, replay/idempotency tests, malformed-event isolation, and tutor-only clear behavior.
- [ ] **ANIM-01 (P1):** Connect Next.js animation requests to the FastAPI worker.
- [ ] **ANIM-02 (P1):** Use durable queue/job state and unique artifact paths per job.
- [ ] **ANIM-03 (P1):** Validate inputs and ensure user prompts are never interpolated as executable Python source.

## Gurukula World classroom runtime

- [x] **GW-01 (P0):** Add authenticated classroom creation, invitation joining, member-only session/roster reads, participant leave, and host lifecycle transitions inside the existing Next.js/Prisma modular monolith. Enforce course/lesson ownership, server-derived roles, hashed expiring secrets, same-origin mutation checks, compare-and-set lifecycle transitions, and PostgreSQL integrity constraints. Focused route/security tests and the isolated classroom migration-adoption rehearsal pass. The realtime transport and durable event log are intentionally not part of this increment.
- [ ] **GW-02 (P0):** Add an append-only, durable, per-session ordered event log. Allocate sequence numbers transactionally, enforce unique `(sessionId, sequence)` and command idempotency, persist membership/lifecycle/teaching/whiteboard/assessment events, and support cursor-based replay after reconnect. Keep cursor/presence/typing signals ephemeral. Implemented the Prisma event model/migration, per-session transactional sequence counter, unique sequence/command constraints, idempotent append service, authenticated role-scoped append API, bounded cursor replay API, and automatic session-created/join/leave/lifecycle events. Unit/route coverage verifies ordering, idempotent retries (including delayed retry after END), role boundaries, payload limits, and replay pagination. Windows verification: full workspace tests passed (195 tests across six packages), Prisma schema validation passed, and the final production build completed all six workspace tasks successfully. Added an opt-in PostgreSQL integration runner that exercises the real append service in an isolated schema, including 32 concurrent writers, 8-way idempotent retries, conflict rejection, rollback, exclusive cursor pagination, and per-session isolation; wired it into CI after the full migration deployment. The runner passed against the CI PostgreSQL 16/pgvector service after clean migration deployment. It verified 32 concurrent ordered appends, 8-way idempotent retries, payload conflict rejection, rollback, cursor pagination, and session isolation. The final PR CI also passed workspace tests and production build. The API now acquires the session row lock before checking LIVE state, so event append and pause/end/cancel transitions are linearized under READ COMMITTED without serializable retry storms. Snapshot/compaction policy and complete teaching/whiteboard/assessment event producers remain. See `docs/CLASSROOM_EVENTS.md`.
- [ ] **GW-03 (P1):** Integrate the AI Teacher with the existing grounded tutoring engine. The session coordinator should call bounded, typed teacher capabilities; preserve retrieved-source citations, learning objectives, lesson context, and explicit uncertainty; agents must return validated commands rather than write directly to the database.
- [ ] **GW-04 (P1):** Add multi-student live communication and reconnect handling. Keep durable instructional events separate from ephemeral presence. Evaluate a managed WebRTC SFU such as LiveKit for voice/video; issue short-lived least-privilege room grants from the backend and use opaque participant identities.
- [ ] **GW-05 (P1):** Build the interactive classroom UI with roster, teacher/student turn-taking, session controls, and shared whiteboard replay. Add accessibility and low-bandwidth fallbacks before 3D.
- [ ] **GW-06 (P2):** Add opt-in Nepali/English voice interaction, turn-taking and diarization, then consider a 3D campus. Any video-derived engagement features must be consent-based, data-minimized, non-biometric, and must not turn uncertain attention estimates into student performance scores.

## Production readiness

- [ ] **OPS-01 (P1):** Add structured logs, request IDs, error monitoring, and redaction.
- [ ] **OPS-02 (P1):** Add rate limits and quotas to expensive AI/upload endpoints.
- [ ] **QA-01 (P1):** Add Playwright journey: sign in → create course → ingest material → ask grounded question → take quiz → inspect progress.
- [ ] **OPS-03 (P2):** Document deployment, secrets, backups, restore, and rollback.
- [ ] **OPS-04 (P2):** Add dependency/security scanning and accessibility checks.

## Implementation rule

Complete one cohesive task at a time. Add or update tests with each behavior change. Record actual verification output. Do not mark a task complete solely because code was added; mark it complete only after its acceptance criteria and tests are satisfied.
