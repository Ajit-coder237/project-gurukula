import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

type DatabaseModule = typeof import("@tutoros/db");

let prisma = undefined as unknown as DatabaseModule["prisma"];
let retrieveCourseContext =
  undefined as unknown as DatabaseModule["retrieveCourseContext"];
let evaluateRetrievalBenchmark =
  undefined as unknown as DatabaseModule["evaluateRetrievalBenchmark"];
let createQueryEmbedding =
  undefined as unknown as (typeof import("../lib/ingestion/embeddings"))["createQueryEmbedding"];

const expectedChunkSchema = z
  .object({
    chunkId: z.string().min(1),
    materialId: z.string().min(1),
    pageNumber: z.number().int().positive().optional(),
    slideNumber: z.number().int().positive().optional(),
    sectionLabel: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (source) =>
      source.pageNumber !== undefined ||
      source.slideNumber !== undefined ||
      source.sectionLabel !== undefined,
    "Every gold citation must include a page, slide, or section label.",
  );

const benchmarkSchema = z
  .object({
    version: z.literal(1),
    name: z.string().min(1),
    courseId: z.string().min(1),
    kValues: z.array(z.number().int().min(1).max(20)).min(1),
    queries: z
      .array(
        z.object({
          id: z.string().min(1),
          query: z.string().min(1),
          relevantChunks: z.array(expectedChunkSchema).min(1),
        }),
      )
      .min(1),
  })
  .strict()
  .superRefine((benchmark, context) => {
    if (new Set(benchmark.kValues).size !== benchmark.kValues.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["kValues"],
        message: "K values must be unique.",
      });
    }
    if (
      new Set(benchmark.queries.map((query) => query.id)).size !==
      benchmark.queries.length
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["queries"],
        message: "Query IDs must be unique.",
      });
    }
    benchmark.queries.forEach((query, index) => {
      if (
        new Set(query.relevantChunks.map((chunk) => chunk.chunkId)).size !==
        query.relevantChunks.length
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["queries", index, "relevantChunks"],
          message: "Relevant chunk IDs must be unique within a query.",
        });
      }
    });
  });

function sourceMetadataMatches(
  metadata: unknown,
  expected: {
    pageNumber?: number;
    slideNumber?: number;
    sectionLabel?: string;
  },
) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return false;
  }
  const actual = metadata as Record<string, unknown>;
  return (
    (expected.pageNumber === undefined ||
      actual.pageNumber === expected.pageNumber) &&
    (expected.slideNumber === undefined ||
      actual.slideNumber === expected.slideNumber) &&
    (expected.sectionLabel === undefined ||
      actual.sectionLabel === expected.sectionLabel)
  );
}

function formatMetric(value: number | null) {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

async function main() {
  // Load the workspace environment before constructing Prisma or OpenAI clients.
  const workspaceEnvPath = path.resolve(process.cwd(), "../../.env");
  if (existsSync(workspaceEnvPath)) process.loadEnvFile(workspaceEnvPath);

  const [databaseModule, embeddingsModule] = await Promise.all([
    import("@tutoros/db"),
    import("../lib/ingestion/embeddings"),
  ]);
  prisma = databaseModule.prisma;
  retrieveCourseContext = databaseModule.retrieveCourseContext;
  evaluateRetrievalBenchmark = databaseModule.evaluateRetrievalBenchmark;
  createQueryEmbedding = embeddingsModule.createQueryEmbedding;

  const [benchmarkPath, reportPath] = process.argv.slice(2);
  if (!benchmarkPath) {
    throw new Error(
      "Usage: pnpm --filter @tutoros/web retrieval:evaluate -- <benchmark.json> [report.json]",
    );
  }

  const input = JSON.parse(await readFile(path.resolve(benchmarkPath), "utf8"));
  const parsed = benchmarkSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid retrieval benchmark:\n${parsed.error.toString()}`);
  }
  const benchmark = parsed.data;
  const maxK = Math.max(...benchmark.kValues);

  const course = await prisma.course.findUnique({
    where: { id: benchmark.courseId },
    select: { id: true, title: true },
  });
  if (!course) {
    throw new Error(
      `Course "${benchmark.courseId}" does not exist in the configured database.`,
    );
  }

  const goldChunks = benchmark.queries.flatMap((query) =>
    query.relevantChunks.map((source) => ({ queryId: query.id, source })),
  );
  const uniqueGoldIds = [
    ...new Set(goldChunks.map((item) => item.source.chunkId)),
  ];
  const storedChunks = await prisma.chunk.findMany({
    where: { id: { in: uniqueGoldIds } },
    select: {
      id: true,
      materialId: true,
      isActive: true,
      metadata: true,
      material: { select: { courseId: true } },
    },
  });
  const storedById = new Map(storedChunks.map((chunk) => [chunk.id, chunk]));

  for (const item of goldChunks) {
    const stored = storedById.get(item.source.chunkId);
    if (!stored || !stored.isActive) {
      throw new Error(
        `Gold chunk "${item.source.chunkId}" for query "${item.queryId}" is missing or inactive.`,
      );
    }
    if (
      stored.materialId !== item.source.materialId ||
      stored.material.courseId !== benchmark.courseId
    ) {
      throw new Error(
        `Gold chunk "${item.source.chunkId}" is not in the benchmark course/material.`,
      );
    }
    if (!sourceMetadataMatches(stored.metadata, item.source)) {
      throw new Error(
        `Gold source location for chunk "${item.source.chunkId}" does not match its stored page/slide/section metadata.`,
      );
    }
  }

  const resultsByQuery: Record<
    string,
    Array<{
      chunkId: string;
      materialId: string;
      pageNumber?: number;
      slideNumber?: number;
      sectionLabel?: string;
    }>
  > = {};

  // Keep evaluation deterministic and gentle on the embedding provider:
  // query embeddings are generated sequentially using the production model.
  for (const benchmarkQuery of benchmark.queries) {
    console.info(`Evaluating ${benchmarkQuery.id}: ${benchmarkQuery.query}`);
    const queryEmbedding = await createQueryEmbedding(benchmarkQuery.query);
    const results = await retrieveCourseContext(
      benchmark.courseId,
      benchmarkQuery.query,
      maxK,
      queryEmbedding,
    );
    resultsByQuery[benchmarkQuery.id] = results.map((result) => ({
      chunkId: result.chunkId,
      materialId: result.materialId,
      ...(result.pageNumber !== undefined
        ? { pageNumber: result.pageNumber }
        : {}),
      ...(result.slideNumber !== undefined
        ? { slideNumber: result.slideNumber }
        : {}),
      ...(result.sectionLabel !== undefined
        ? { sectionLabel: result.sectionLabel }
        : {}),
    }));
  }

  const report = {
    benchmark: benchmark.name,
    course: { id: course.id, title: course.title },
    evaluatedAt: new Date().toISOString(),
    embeddingModel: "text-embedding-3-small",
    retrieval: "semantic + PostgreSQL full-text + weighted RRF (0.7 / 0.3)",
    metrics: evaluateRetrievalBenchmark(
      benchmark.queries,
      resultsByQuery,
      benchmark.kValues,
    ),
  };

  console.log("\nRetrieval benchmark summary");
  console.log("| K | Precision@K | Recall@K | MRR@K | Citation accuracy@K |");
  console.log("|---:|---:|---:|---:|---:|");
  for (const metric of report.metrics.evaluatedAtK) {
    console.log(
      `| ${metric.k} | ${formatMetric(metric.precisionAtK)} | ${formatMetric(metric.recallAtK)} | ${formatMetric(metric.mrrAtK)} | ${formatMetric(metric.citationAccuracyAtK)} |`,
    );
  }
  console.log(
    "\nCitation accuracy is measured only over relevant chunks retrieved at K. A missing or incorrect material/page/slide/section reference counts as incorrect.",
  );

  const serialized = JSON.stringify(report, null, 2) + "\n";
  if (reportPath) {
    const destination = path.resolve(reportPath);
    await writeFile(destination, serialized, "utf8");
    console.info(`Full query-level report written to ${destination}`);
  } else {
    console.log("\nFull report JSON");
    console.log(serialized);
  }
}

main()
  .catch((error: unknown) => {
    console.error(
      "Retrieval evaluation failed:",
      error instanceof Error ? (error.stack ?? error.message) : error,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    if (prisma) await prisma.$disconnect();
  });
