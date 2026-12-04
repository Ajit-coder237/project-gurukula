# Retrieval evaluation

This repository now has an offline metric library and a runner that evaluates the actual course-scoped hybrid retrieval path. It does **not** include a completed, human-reviewed production benchmark or claim a measured retrieval score yet. The template is intentionally marked with placeholder IDs.

## 1. Build a reviewed gold set

Start with one course whose materials have completed ingestion. Copy `docs/retrieval-benchmark.template.json` and replace every placeholder.

For each query:

- Write a realistic learner question. Include both Nepali and English if the course is taught in both languages; include paraphrases rather than only textbook headings.
- Have a reviewer read the source material and identify every chunk that contains enough evidence to answer the question. Do this independently of the retrieval results to avoid judging the system against its own output.
- Record the active `chunkId`, `materialId`, and at least one source locator: `pageNumber`, `slideNumber`, or `sectionLabel`. The runner verifies that each gold chunk exists, is active, belongs to the selected course/material, and has the stated source metadata.
- Include genuinely unanswerable questions only in a future separate abstention benchmark; this ranking benchmark requires at least one relevant chunk for each query.

A useful first review set is 30–50 queries across definitions, conceptual explanations, worked examples, multi-step questions, and bilingual paraphrases. Keep a note of who reviewed the labels and resolve disagreements before treating scores as a baseline.

## 2. Run the benchmark

The runner needs:

- `DATABASE_URL` pointing at the environment containing the completed course.
- `OPENAI_API_KEY` to embed each query using the same `text-embedding-3-small` model as production retrieval.
- A benchmark JSON file whose `courseId` and gold chunk/source IDs match that database.

From the repository root:

```bash
pnpm --filter @tutoros/web retrieval:evaluate -- docs/my-reviewed-course-benchmark.json docs/retrieval-report.json
```

The runner processes queries sequentially, calls the production query-embedding and `retrieveCourseContext` implementations, evaluates the returned top-K list, prints a summary table, and writes the full per-query report to the optional second path. It is read-only with respect to the course database.

## 3. Metric definitions

For a query with K retrieved results:

- **Precision@K** = relevant retrieved chunks / K. K remains the denominator even when fewer than K results are returned.
- **Recall@K** = relevant retrieved chunks / all gold relevant chunks for that query.
- **MRR@K** = reciprocal rank of the first relevant retrieved chunk, or zero if none is found in the top K.
- **Citation accuracy@K** = correct source references / relevant chunks retrieved in the top K. A citation is correct only when its material ID and every gold source locator supplied for that chunk match.

Precision, recall, and MRR are macro-averaged across queries. Citation accuracy is micro-averaged across relevant chunks retrieved at K; it is reported as `n/a` when no relevant chunk was retrieved. Repeated chunk IDs in a result list are de-duplicated before scoring.

These metrics measure retrieval ranking and evidence provenance, not answer correctness, teaching quality, or whether the generated explanation faithfully uses the evidence. Those require a separate answer-quality review.

## 4. Baseline and reranker experiments

First record the hybrid baseline exactly as configured: `text-embedding-3-small`, PostgreSQL full-text search, semantic weight 0.7, lexical weight 0.3, and reciprocal-rank fusion. Keep the benchmark file fixed while comparing changes.

A reranker experiment should report the same metrics on the same query set, plus latency and provider/token cost. Do not choose a reranker or claim improvement from a tiny sample; review failures query by query and look for regressions in Nepali queries and source citations. No performance threshold is hard-coded before a reviewed baseline exists.

## 5. Live PostgreSQL queue integration test

The queue also has an opt-in integration runner. It creates a uniquely named schema, creates only the minimum tables needed by the queue, runs the real Prisma-backed queue functions, and drops only that schema in a `finally` block.

Use a **disposable PostgreSQL database** (not production) and explicitly opt in:

```powershell
$env:DATABASE_URL = "postgresql://USER:PASSWORD@HOST:5432/DISPOSABLE_DB?sslmode=require"
$env:ALLOW_DISPOSABLE_POSTGRES_SCHEMA = "1"
pnpm --filter @tutoros/db test:postgres
```

The test verifies 12 simultaneous claims do not duplicate a job, an empty queue returns no job, an expired lease can be reclaimed by a new owner, the previous owner can no longer renew it, a current owner can complete it, and an expired job at its final attempt transitions its job and material to FAILED.

The runner is intentionally destructive only inside the generated integration schema. It requires permission to create and drop schemas. Do not run it against a production database. Verified on 2026-12-03 against a disposable PostgreSQL 16 cluster in WSL Ubuntu 24.04. The integration runner passed all queue concurrency, empty-queue, lease-recovery/ownership, completion, and exhausted-attempt failure checks. The generated schema was dropped by the runner, the temporary network trust rule was removed, PostgreSQL was restored to localhost-only listening and stopped, and temporary password/install artifacts were removed. This verifies the queue integration against the local disposable cluster; it does not replace testing against the deployment database or a reviewed course retrieval benchmark.
