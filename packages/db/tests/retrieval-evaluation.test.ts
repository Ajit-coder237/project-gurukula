import { describe, expect, it } from "vitest";
import {
  evaluateRetrievalBenchmark,
  type RetrievalBenchmarkCase,
  type RetrievedChunkSource,
} from "../src/retrieval-evaluation";

const cases: RetrievalBenchmarkCase[] = [
  {
    id: "bayes-theorem",
    query: "State Bayes' theorem.",
    relevantChunks: [
      {
        chunkId: "bayes-1",
        materialId: "probability-book",
        pageNumber: 42,
      },
      {
        chunkId: "bayes-2",
        materialId: "lecture-slides",
        slideNumber: 11,
      },
    ],
  },
  {
    id: "conditional-probability",
    query: "What is conditional probability?",
    relevantChunks: [
      {
        chunkId: "conditional-1",
        materialId: "probability-notes",
        pageNumber: 8,
        sectionLabel: "Conditional probability",
      },
    ],
  },
];

function result(
  chunkId: string,
  materialId: string,
  location: Pick<
    RetrievedChunkSource,
    "pageNumber" | "slideNumber" | "sectionLabel"
  > = {},
): RetrievedChunkSource {
  return { chunkId, materialId, ...location };
}

describe("retrieval benchmark metrics", () => {
  it("calculates precision, recall, MRR and citation accuracy at each K", () => {
    const report = evaluateRetrievalBenchmark(
      cases,
      {
        "bayes-theorem": [
          result("bayes-1", "probability-book", { pageNumber: 41 }),
          result("unrelated-1", "other-material", { pageNumber: 2 }),
          result("bayes-2", "lecture-slides", { slideNumber: 11 }),
        ],
        "conditional-probability": [
          result("unrelated-2", "other-material", { pageNumber: 3 }),
          result("conditional-1", "probability-notes", {
            pageNumber: 8,
            sectionLabel: "Conditional probability",
          }),
        ],
      },
      [1, 3],
    );

    expect(report.queryCount).toBe(2);
    expect(report.evaluatedAtK).toEqual([
      {
        k: 1,
        precisionAtK: 0.5,
        recallAtK: 0.25,
        mrrAtK: 0.5,
        citationAccuracyAtK: 0,
        relevantRetrieved: 1,
        citationCorrect: 0,
      },
      {
        k: 3,
        precisionAtK: 0.5,
        recallAtK: 1,
        mrrAtK: 0.75,
        citationAccuracyAtK: 2 / 3,
        relevantRetrieved: 3,
        citationCorrect: 2,
      },
    ]);
  });

  it("does not count missing or incorrect source locations as correct citations", () => {
    const report = evaluateRetrievalBenchmark(
      [cases[1]],
      {
        "conditional-probability": [
          result("conditional-1", "probability-notes"),
        ],
      },
      [1],
    );

    expect(report.evaluatedAtK[0].recallAtK).toBe(1);
    expect(report.evaluatedAtK[0].citationAccuracyAtK).toBe(0);
  });

  it("deduplicates repeated retrieved chunk IDs before calculating metrics", () => {
    const report = evaluateRetrievalBenchmark(
      [cases[0]],
      {
        "bayes-theorem": [
          result("bayes-1", "probability-book", { pageNumber: 42 }),
          result("bayes-1", "probability-book", { pageNumber: 42 }),
          result("bayes-2", "lecture-slides", { slideNumber: 11 }),
        ],
      },
      [2],
    );

    expect(report.evaluatedAtK[0].precisionAtK).toBe(1);
    expect(report.evaluatedAtK[0].recallAtK).toBe(1);
    expect(report.perQuery[0].retrievedChunkIds).toEqual([
      "bayes-1",
      "bayes-2",
    ]);
  });

  it("returns zero ranking metrics and undefined citation accuracy when there are no hits", () => {
    const report = evaluateRetrievalBenchmark(
      [cases[1]],
      {
        "conditional-probability": [result("unrelated-1", "other-material")],
      },
      [1, 3],
    );

    expect(report.evaluatedAtK[0]).toMatchObject({
      precisionAtK: 0,
      recallAtK: 0,
      mrrAtK: 0,
      citationAccuracyAtK: null,
    });
  });

  it("rejects invalid K values and duplicate benchmark IDs", () => {
    expect(() => evaluateRetrievalBenchmark(cases, {}, [0])).toThrow(
      "between 1 and 20",
    );
    expect(() => evaluateRetrievalBenchmark(cases, {}, [1, 1])).toThrow(
      "between 1 and 20",
    );
    expect(() =>
      evaluateRetrievalBenchmark([cases[0], cases[0]], {}, [1]),
    ).toThrow("unique");
  });

  it("requires at least one gold relevant chunk per query", () => {
    expect(() =>
      evaluateRetrievalBenchmark(
        [{ id: "empty", query: "An unsupported question", relevantChunks: [] }],
        {},
        [1],
      ),
    ).toThrow("at least one relevant chunk");
  });
});
