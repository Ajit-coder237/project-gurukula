export interface ExpectedChunkSource {
  chunkId: string;
  materialId: string;
  pageNumber?: number;
  slideNumber?: number;
  sectionLabel?: string;
}

export interface RetrievalBenchmarkCase {
  id: string;
  query: string;
  relevantChunks: ExpectedChunkSource[];
}

export interface RetrievedChunkSource {
  chunkId: string;
  materialId: string;
  pageNumber?: number;
  slideNumber?: number;
  sectionLabel?: string;
}

export interface RetrievalMetricAtK {
  k: number;
  precisionAtK: number;
  recallAtK: number;
  mrrAtK: number;
  citationAccuracyAtK: number | null;
  relevantRetrieved: number;
  citationCorrect: number;
}

export interface RetrievalBenchmarkQueryResult {
  id: string;
  query: string;
  retrievedChunkIds: string[];
  metrics: RetrievalMetricAtK[];
}

export interface RetrievalBenchmarkReport {
  queryCount: number;
  evaluatedAtK: RetrievalMetricAtK[];
  perQuery: RetrievalBenchmarkQueryResult[];
}

function validateKValues(kValues: number[]) {
  if (kValues.length === 0) {
    throw new Error("At least one K value is required.");
  }

  const unique = new Set<number>();
  for (const k of kValues) {
    if (!Number.isInteger(k) || k < 1 || k > 20) {
      throw new Error("K values must be unique integers between 1 and 20.");
    }
    if (unique.has(k)) {
      throw new Error("K values must be unique integers between 1 and 20.");
    }
    unique.add(k);
  }

  return [...kValues].sort((a, b) => a - b);
}

function hasCorrectCitation(
  actual: RetrievedChunkSource,
  expected: ExpectedChunkSource,
) {
  if (actual.materialId !== expected.materialId) return false;
  if (
    expected.pageNumber !== undefined &&
    actual.pageNumber !== expected.pageNumber
  ) {
    return false;
  }
  if (
    expected.slideNumber !== undefined &&
    actual.slideNumber !== expected.slideNumber
  ) {
    return false;
  }
  if (
    expected.sectionLabel !== undefined &&
    actual.sectionLabel !== expected.sectionLabel
  ) {
    return false;
  }
  return true;
}

function uniqueRetrievedChunks(rows: RetrievedChunkSource[]) {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.chunkId)) return false;
    seen.add(row.chunkId);
    return true;
  });
}

/**
 * Calculates macro-averaged precision, recall and reciprocal rank across
 * reviewed query cases. Citation accuracy is micro-averaged across relevant
 * chunks returned at K: correct source references / relevant chunks returned.
 * Precision@K always divides by K, so a short result list is not rewarded.
 */
export function evaluateRetrievalBenchmark(
  cases: RetrievalBenchmarkCase[],
  resultsByQuery: Record<string, RetrievedChunkSource[]>,
  requestedKValues: number[] = [1, 3, 5, 10],
): RetrievalBenchmarkReport {
  if (cases.length === 0) {
    throw new Error("The retrieval benchmark must contain at least one query.");
  }

  const kValues = validateKValues(requestedKValues);
  const queryIds = new Set<string>();
  const perQuery: RetrievalBenchmarkQueryResult[] = [];

  for (const benchmarkCase of cases) {
    if (!benchmarkCase.id.trim() || queryIds.has(benchmarkCase.id)) {
      throw new Error("Benchmark query IDs must be non-empty and unique.");
    }
    queryIds.add(benchmarkCase.id);

    if (benchmarkCase.relevantChunks.length === 0) {
      throw new Error(
        `Query "${benchmarkCase.id}" must have at least one relevant chunk.`,
      );
    }

    const expectedById = new Map<string, ExpectedChunkSource>();
    for (const expected of benchmarkCase.relevantChunks) {
      if (expectedById.has(expected.chunkId)) {
        throw new Error(
          `Query "${benchmarkCase.id}" repeats relevant chunk "${expected.chunkId}".`,
        );
      }
      expectedById.set(expected.chunkId, expected);
    }

    const retrieved = uniqueRetrievedChunks(
      resultsByQuery[benchmarkCase.id] ?? [],
    );
    const metrics = kValues.map((k): RetrievalMetricAtK => {
      const topK = retrieved.slice(0, k);
      const relevant = topK.filter((item) => expectedById.has(item.chunkId));
      const firstRelevantIndex = topK.findIndex((item) =>
        expectedById.has(item.chunkId),
      );
      const citationCorrect = relevant.filter((item) =>
        hasCorrectCitation(item, expectedById.get(item.chunkId)!),
      ).length;

      return {
        k,
        precisionAtK: relevant.length / k,
        recallAtK: relevant.length / expectedById.size,
        mrrAtK: firstRelevantIndex === -1 ? 0 : 1 / (firstRelevantIndex + 1),
        citationAccuracyAtK:
          relevant.length === 0 ? null : citationCorrect / relevant.length,
        relevantRetrieved: relevant.length,
        citationCorrect,
      };
    });

    perQuery.push({
      id: benchmarkCase.id,
      query: benchmarkCase.query,
      retrievedChunkIds: retrieved.map((item) => item.chunkId),
      metrics,
    });
  }

  const evaluatedAtK = kValues.map((k): RetrievalMetricAtK => {
    const queryMetrics = perQuery.map((query) =>
      query.metrics.find((metric) => metric.k === k)!,
    );
    const relevantRetrieved = queryMetrics.reduce(
      (sum, metric) => sum + metric.relevantRetrieved,
      0,
    );
    const citationCorrect = queryMetrics.reduce(
      (sum, metric) => sum + metric.citationCorrect,
      0,
    );

    return {
      k,
      precisionAtK:
        queryMetrics.reduce((sum, metric) => sum + metric.precisionAtK, 0) /
        queryMetrics.length,
      recallAtK:
        queryMetrics.reduce((sum, metric) => sum + metric.recallAtK, 0) /
        queryMetrics.length,
      mrrAtK:
        queryMetrics.reduce((sum, metric) => sum + metric.mrrAtK, 0) /
        queryMetrics.length,
      citationAccuracyAtK:
        relevantRetrieved === 0 ? null : citationCorrect / relevantRetrieved,
      relevantRetrieved,
      citationCorrect,
    };
  });

  return {
    queryCount: cases.length,
    evaluatedAtK,
    perQuery,
  };
}
