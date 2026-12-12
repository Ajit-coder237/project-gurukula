import { describe, expect, it } from "vitest";
import { createProvenanceChunks } from "../src/ingestion";
import { rankHybridCandidates, type RankedChunkRow } from "../src/retrieval";

function row(
  chunkId: string,
  metadata: Record<string, unknown> = {},
): RankedChunkRow {
  return {
    chunkId,
    materialId: "material-1",
    title: "Probability notes",
    content: "Conditional probability and Bayes theorem",
    metadataJson: JSON.stringify(metadata),
  };
}

describe("provenance-aware ingestion", () => {
  it("keeps page and slide sections separate and records source provenance", () => {
    const chunks = createProvenanceChunks(
      [
        {
          text: "First page has conditional probability",
          pageNumber: 1,
          sectionLabel: "Page 1",
        },
        {
          text: "Second page explains Bayes theorem",
          pageNumber: 2,
          sectionLabel: "Page 2",
        },
        {
          text: "Slide three has a worked example",
          slideNumber: 3,
          sectionLabel: "Slide 3",
        },
      ],
      100,
      10,
    );

    expect(chunks).toHaveLength(3);
    expect(chunks.map((chunk) => chunk.ordinal)).toEqual([0, 1, 2]);
    expect(chunks[0].metadata).toMatchObject({
      source: "document-ingestion",
      sourceSectionIndex: 1,
      pageNumber: 1,
      sectionLabel: "Page 1",
    });
    expect(chunks[1].metadata.pageNumber).toBe(2);
    expect(chunks[2].metadata).toMatchObject({
      slideNumber: 3,
      sectionLabel: "Slide 3",
    });
  });

  it("assigns deterministic ordinals across sections", () => {
    const chunks = createProvenanceChunks(
      [
        { text: "one two three four five six", pageNumber: 1 },
        { text: "seven eight nine ten eleven twelve", pageNumber: 2 },
      ],
      4,
      2,
    );

    expect(chunks.map((chunk) => chunk.ordinal)).toEqual([0, 1, 2, 3]);
    expect(chunks[0].metadata.pageNumber).toBe(1);
    expect(chunks[2].metadata.pageNumber).toBe(2);
  });
});

describe("hybrid retrieval ranking", () => {
  it("combines semantic and lexical rankings with reciprocal-rank fusion", () => {
    const semantic = [
      row("semantic-top"),
      row("hybrid-top"),
      row("semantic-third"),
    ];
    const lexical = [
      row("hybrid-top"),
      row("lexical-second"),
      row("semantic-top"),
    ];

    const results = rankHybridCandidates(semantic, lexical, 3);

    expect(results.map((item) => item.chunkId)).toEqual([
      "semantic-top",
      "hybrid-top",
      "semantic-third",
    ]);
  });

  it("retains source page and slide metadata in retrieval results", () => {
    const results = rankHybridCandidates(
      [],
      [row("page-chunk", { pageNumber: 7, sectionLabel: "Chapter 2" })],
      5,
    );

    expect(results[0]).toMatchObject({
      chunkId: "page-chunk",
      pageNumber: 7,
      sectionLabel: "Chapter 2",
    });
  });

  it("tolerates legacy or malformed metadata without breaking search", () => {
    const legacy: RankedChunkRow = {
      ...row("legacy"),
      metadataJson: "not-json",
    };
    const results = rankHybridCandidates([], [legacy], 5);

    expect(results).toHaveLength(1);
    expect(results[0].snippet).toContain("Bayes theorem");
    expect(results[0]).not.toHaveProperty("pageNumber");
  });

  it("returns an empty result for empty candidate sets", () => {
    expect(rankHybridCandidates([], [], 5)).toEqual([]);
  });
});
