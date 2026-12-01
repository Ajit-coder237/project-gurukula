# TutorOS Repository Review & Implementation Roadmap

> **Review date:** 2026-12-01  
> **Repository:** [Ajit-coder237/project-gurukula](https://github.com/Ajit-coder237/project-gurukula)  
> **Default branch reviewed:** `master`  
> **Product name in source:** TutorOS (repository name: project-gurukula)

## 1. Executive summary

TutorOS is an early-stage AI tutoring platform organized as a TypeScript monorepo with a Next.js web application, shared packages, a PostgreSQL/Prisma data layer, and a Python FastAPI + Manim animation service.

The repository already contains meaningful architectural scaffolding and several initial tutoring workflows. However, the presence of routes, schema models, and service folders should not be confused with production-ready, end-to-end functionality. The most important next step is to make the existing vertical slice reliable: authenticated student → course/material → ingestion → grounded retrieval → tutor response → assessment → progress evidence.

**Recommended priority:** establish a reproducible baseline, close authentication/data-isolation gaps, implement real document ingestion and semantic retrieval, then make tutoring and assessment evidence-driven. Avoid a broad rewrite or premature expansion into additional infrastructure.

## 2. Scope and confidence

This is a static source-code review of the repository files inspected on 2026-12-01. No dependency installation, local build, type-check, lint, database migration, service startup, or automated test execution was performed as part of this review.

Consequently:
- “Present” means code/schema/configuration was found in the inspected repository.
- “Partial” means a component exists but the full workflow or production behavior was not established.
- “Not verified” means runtime behavior has not been demonstrated.
- No claim is made that the project currently builds or that its tests pass.

Before implementation, re-check the current branch because the repository may have changed since this review.

## 3. Current implementation inventory

### 3.1 Platform and repository structure

| Area | Observed state | Assessment |
|---|---|---|
| Monorepo | pnpm workspace and Turborepo configuration | Present |
| Web application | Next.js 15 / TypeScript | Present |
| Shared packages | AI, DB, types, UI, config | Present |
| Database | PostgreSQL + Prisma schema; pgvector-related schema | Present, runtime not verified |
| AI provider | OpenAI Responses API integration, configured around `gpt-4.1-mini` | Initial integration |
| Animation service | Python FastAPI service using Manim | Initial service scaffold |
| Local infrastructure | Docker Compose and environment example | Present; startup not verified |
| Authentication | Clerk middleware integration point | Partial; route-level enforcement needs work |
| Whiteboard | tldraw integration and whiteboard action/event concepts | Partial |

### 3.2 Tutor and AI behavior

The code includes:
- Teaching modes such as lecture, Socratic, problem solving, quiz, revision, and exam preparation.
- Explanation styles such as simple, standard university, exam-focused, intuitive, and formal proof.
- A pedagogical system prompt and structured-response expectations.
- Follow-up questions and practice-task concepts.
- A basic mastery utility.

These are useful foundations, but the full student learning loop needs validation and stronger evidence-based state updates.

### 3.3 Data, ingestion, and retrieval

The Prisma schema includes entities for users, courses, materials, modules, topics, lessons, messages, chunks/embeddings, mastery, misconceptions, quizzes/attempts, flashcards, recommendations, animation jobs, and whiteboard events.

Initial text chunking with overlap and retrieval code are present. The inspected retrieval implementation appears to use chunk ordering and simple word-overlap scoring rather than a complete embedding-generation and pgvector similarity-search pipeline. The ingestion endpoint accepts extracted text; a complete user-facing upload and extraction pipeline for common document formats was not established.

### 3.4 Whiteboard and animation

The web application has tldraw integration points, typed whiteboard action concepts, and persistence of events. A complete client-side command interpreter that reliably turns tutor actions into visible whiteboard operations still needs to be implemented and tested.

The Python service exposes animation job concepts and uses Manim. The Next.js animation route appears to create a database job without a verified dispatch-to-worker lifecycle. The service's in-memory queue/state is not durable across process restarts.

## 4. Findings and priorities

### P0 — Resolve before real multi-user use

#### P0.1 Authentication and tenant isolation

The inspected middleware initializes Clerk integration, but protected API routes need explicit authentication and authorization. Demo-user behavior was found in course/lesson flows, including a `findFirst()` user lookup and hard-coded demo identity values.

**Required outcome**
- Resolve the authenticated Clerk identity on every protected request.
- Create or synchronize the corresponding database user safely.
- Enforce ownership for courses, lessons, materials, quizzes, and all related resources.
- Return appropriate 401/403 responses.
- Remove demo identity fallbacks from normal production paths.
- Add cross-user access tests for every resource family.

#### P0.2 Real document ingestion

The current ingestion path accepts extracted text rather than providing a complete document upload and extraction workflow.

**Required outcome**
- Support PDF, DOCX, PPTX, and TXT uploads initially.
- Validate MIME type, extension, file size, and content.
- Store originals in object storage (S3-compatible storage is suitable).
- Extract text while retaining page/slide and source metadata.
- Chunk deterministically and preserve provenance.
- Track processing states such as QUEUED, PROCESSING, COMPLETED, and FAILED.
- Add retries, failure reasons, and safe cleanup.

#### P0.3 Semantic retrieval / grounded RAG

The presence of an embedding field or pgvector extension does not itself provide semantic search.

**Required outcome**
- Generate embeddings for stored chunks using a documented, versioned embedding model.
- Persist vectors and model/version metadata.
- Implement pgvector similarity search with course/material filters.
- Add keyword + vector hybrid retrieval and optional reranking.
- Return source references (document, page/slide, chunk) with tutor answers.
- Evaluate retrieval with a small curated query set using Recall@K, Precision@K, and MRR.

### P1 — Core learning correctness

#### P1.1 Evidence-based mastery

A fixed increment (for example, a constant mastery increase) is not a defensible representation of student understanding.

**Required outcome**
- Update mastery only from observable evidence: student explanations, graded quiz answers, practice attempts, and demonstrated correction of misconceptions.
- Track confidence, evidence source, timestamp, and topic.
- Avoid selecting the first topic as a substitute for identifying the relevant learning objective.
- Add deterministic unit tests for mastery transitions.

#### P1.2 Correct quiz generation and grading

The inspected quiz route calls the model but appears to persist a hard-coded sample question rather than reliably persisting the generated quiz output.

**Required outcome**
- Define a strict quiz schema and validate model output.
- Persist the validated generated questions and answer metadata.
- Separate student-visible question data from answer keys/rubrics.
- Grade submissions server-side and record attempts.
- Add tests for malformed model output, partial answers, and grading.

#### P1.3 Tutor response reliability

**Required outcome**
- Load and persist conversation history correctly.
- Ground factual/course-specific claims in retrieved material.
- Include citations/source references where available.
- Validate structured model output before rendering or executing actions.
- Handle provider timeouts, rate limits, and malformed responses.
- Add “check understanding” steps and safe fallback behavior when sources are insufficient.

### P1 — Interactive learning tools

#### P1.4 Whiteboard execution

Build a typed, versioned command interpreter for the supported whiteboard action schema. Validate commands, apply them client-side, persist state/events, and support replay/recovery. Unknown or malformed commands must fail safely.

#### P1.5 Animation job lifecycle

Connect the Next.js API to the FastAPI worker. Use durable job state and a persistent queue (Redis-backed queue or an equivalent fit for the deployment). Store outputs in object storage and associate each output with its exact job ID. Avoid shared fixed output filenames. Validate all inputs and do not interpolate arbitrary user prompts into executable Python source.

## 5. Recommended implementation sequence

Work in small, reviewable pull requests. Each milestone should have acceptance criteria and automated tests.

### Milestone 0 — Establish a trustworthy baseline

1. Inspect package scripts, workspace configuration, environment variables, and Docker Compose.
2. Confirm the supported Node.js, pnpm, and Python versions.
3. Install dependencies using the repository's intended package manager.
4. Generate Prisma client and validate the schema.
5. Start the database and run migrations from a clean state.
6. Run type-check, lint, unit tests, and production build where scripts exist.
7. Start the web and animation services and smoke-test their health endpoints.
8. Record exact commands, versions, outputs, and failures in `docs/BASELINE_RESULTS.md`.
9. Add CI checks only after confirming the real scripts and service requirements.

**Exit criteria:** a new developer can follow the documented setup and reproduce the same baseline.

### Milestone 1 — Authentication and authorization

1. Add a shared server-side Clerk authentication helper.
2. Add safe Clerk-to-database user synchronization.
3. Require authentication in protected API handlers.
4. Scope every database read/write to the authenticated user or authorized tenant.
5. Remove demo-user fallbacks from production routes.
6. Add 401, 403, ownership, and cross-tenant regression tests.

**Exit criteria:** one user cannot read or mutate another user's courses, lessons, materials, or assessments.

### Milestone 2 — Document ingestion

1. Add authenticated upload endpoint and upload UI.
2. Add object-storage abstraction and local development implementation.
3. Implement PDF, DOCX, PPTX, and TXT extraction.
4. Preserve source/page/slide metadata.
5. Add chunking, deduplication, and processing-state transitions.
6. Add retry and failure handling.
7. Test large, empty, malformed, unsupported, and scanned documents.

**Exit criteria:** a user can upload a supported document and inspect its extracted content and processing status.

### Milestone 3 — Retrieval and evaluation

1. Choose and document the embedding model and dimensions.
2. Add embedding generation with batching, retry, and rate-limit handling.
3. Persist vectors and embedding model version.
4. Implement pgvector top-K retrieval with metadata filters.
5. Add keyword/vector hybrid ranking and reranking if justified by evaluation.
6. Return provenance with every retrieved chunk.
7. Create a small manually reviewed retrieval benchmark.
8. Measure Recall@K, Precision@K, and MRR; record results and limitations.

**Exit criteria:** course questions retrieve relevant passages with source provenance and reproducible evaluation results.

### Milestone 4 — Reliable tutor vertical slice

1. Use authenticated lesson ownership and persisted conversation history.
2. Retrieve course-specific context before generating an answer.
3. Enforce a structured response schema.
4. Display source citations and communicate when evidence is insufficient.
5. Add teaching-mode behavior and comprehension checks.
6. Add provider error handling, timeouts, and rate limits.
7. Add API integration tests for the complete student interaction.

**Exit criteria:** a student can ask a question about an uploaded course document and receive a grounded, traceable answer.

### Milestone 5 — Assessment and adaptive learning

1. Implement schema-validated quiz generation.
2. Persist generated questions and protected answer keys.
3. Implement grading and feedback.
4. Track mastery from actual learning evidence.
5. Track misconceptions and their resolution.
6. Add spaced-repetition and recommendation logic with transparent rules.
7. Test mastery updates and recommendation decisions.

**Exit criteria:** assessment results measurably and reproducibly update student progress.

### Milestone 6 — Whiteboard and animation

1. Finalize typed whiteboard action contracts.
2. Implement a safe command interpreter and replayable state.
3. Add integration tests for each supported command.
4. Connect web animation requests to the Python service.
5. Add durable queue/job state and progress updates.
6. Store artifacts under unique job IDs.
7. Validate prompts and generated scenes; never execute raw model/user code.
8. Test worker restarts, retries, and failed renders.

**Exit criteria:** tutor responses can trigger reliable whiteboard operations and completed animation jobs can be retrieved by the correct student.

### Milestone 7 — Production readiness

- Add structured logs, error monitoring, and request correlation IDs.
- Add API rate limits and upload quotas.
- Add database indexes and query-performance checks.
- Add backups and restore procedures.
- Add Playwright end-to-end tests for signup, course creation, upload, tutoring, quiz, and progress.
- Document deployment, secrets, migrations, and rollback.
- Add accessibility and responsive UI checks.
- Establish dependency/security scanning and CI quality gates.

## 6. Suggested engineering stack

Prefer the existing stack and add infrastructure only when a concrete requirement needs it.

| Concern | Recommendation |
|---|---|
| Web | Existing Next.js 15 + TypeScript |
| Authentication | Clerk, enforced server-side |
| Data | PostgreSQL + Prisma |
| Vector retrieval | pgvector |
| AI | Existing OpenAI Responses API; strict output validation |
| Embeddings | Versioned embedding model, configured centrally |
| Storage | S3-compatible object storage |
| Background jobs | Redis-backed queue where durable asynchronous work is required |
| Animation | Existing FastAPI + Manim service |
| Whiteboard | Existing tldraw integration with typed command interpreter |
| Testing | Existing test framework + integration tests + Playwright |
| Observability | Structured logs and Sentry or equivalent |

Do not introduce LangGraph, Kafka, Kubernetes, or additional microservices merely for architectural fashion. First make the existing application and service boundaries reliable.

## 7. Immediate backlog

| ID | Task | Priority | Definition of done |
|---|---|---:|---|
| BASE-01 | Verify install/build/typecheck/test commands | P0 | Baseline report committed with exact outputs |
| AUTH-01 | Implement shared Clerk server auth helper | P0 | Protected routes reject anonymous requests |
| AUTH-02 | Remove demo-user resolution from course/lesson flows | P0 | No demo identity in normal request path |
| AUTH-03 | Enforce resource ownership | P0 | Cross-user tests pass |
| ING-01 | Add secure document upload and storage | P0 | Authenticated upload works |
| ING-02 | Add PDF/DOCX/PPTX/TXT extraction with provenance | P0 | Extraction tests pass |
| RAG-01 | Generate and persist embeddings | P0 | Chunks have versioned vectors |
| RAG-02 | Implement pgvector similarity retrieval | P0 | Relevant top-K results and metadata filters |
| RAG-03 | Add retrieval evaluation dataset and metrics | P1 | Benchmark results documented |
| TUTOR-01 | Validate structured tutor responses | P1 | Invalid model output is safely rejected |
| QUIZ-01 | Persist generated quizzes, not hard-coded samples | P1 | Generated questions survive round trip |
| MAST-01 | Replace fixed mastery increment with evidence-based updates | P1 | Unit tests cover state transitions |
| BOARD-01 | Implement whiteboard command interpreter | P1 | Typed commands render and replay |
| ANIM-01 | Connect API to durable animation worker | P1 | Job lifecycle and artifact retrieval work |
| QA-01 | Add end-to-end student learning journey | P1 | Browser test covers core flow |

## 8. Working agreements for implementation

- Read the relevant code and tests before editing.
- Prefer small changes that preserve the existing architecture.
- Do not rewrite working modules without evidence.
- Do not mark a feature complete because a route, component, or schema model exists.
- Do not silently change public API contracts or database semantics.
- Add tests with each behavioral change.
- Run the narrowest relevant tests, then broader checks.
- Record commands and actual results; never invent successful test output.
- Use migrations for schema changes and document rollback implications.
- Keep secrets out of source control and update `.env.example` when configuration changes.
- Make changes on feature branches and use pull requests for review.
- Stop after each milestone for review rather than attempting the entire roadmap in one large change.

## 9. First implementation assignment

Start with **Milestone 0**. Produce:
- `docs/BASELINE_RESULTS.md` — environment, exact commands, outputs, and unresolved blockers.
- `docs/IMPLEMENTATION_BACKLOG.md` — prioritized actionable tasks with acceptance criteria.
- A concise architecture diagram or written request/data-flow map.
- A list of the smallest safe code changes required for AUTH-01 through AUTH-03.

Do not begin a broad implementation until the baseline is reproducible and the authentication/ownership plan has been reviewed.

---

**Bottom line:** TutorOS has a promising scaffold. The next step is not adding more AI features; it is turning the existing architecture into a secure, testable, end-to-end learning product with measurable retrieval and learning quality.
