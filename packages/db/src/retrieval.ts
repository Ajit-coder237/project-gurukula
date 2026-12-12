import { prisma } from "./client";

const RRF_K = 60;

export interface RankedChunkRow {
  chunkId: string;
  materialId: string;
  title: string;
  content: string;
  metadataJson: string;
}

export interface CourseContext {
  chunkId: string;
  materialId: string;
  title: string;
  snippet: string;
  score: number;
  pageNumber?: number;
  slideNumber?: number;
  sectionLabel?: string;
}

export function rankHybridCandidates(
  semanticRows: RankedChunkRow[],
  lexicalRows: RankedChunkRow[],
  limit: number,
): CourseContext[] {
  const candidates = new Map<
    string,
    {
      row: RankedChunkRow;
      score: number;
      semanticRank?: number;
      lexicalRank?: number;
    }
  >();

  const addRanking = (
    rows: RankedChunkRow[],
    channel: "semanticRank" | "lexicalRank",
    weight: number,
  ) => {
    rows.forEach((row, index) => {
      const existing = candidates.get(row.chunkId) ?? { row, score: 0 };
      existing.row = row;
      existing.score += weight / (RRF_K + index + 1);
      existing[channel] = index + 1;
      candidates.set(row.chunkId, existing);
    });
  };

  if (semanticRows.length > 0) addRanking(semanticRows, "semanticRank", 0.7);
  if (lexicalRows.length > 0) addRanking(lexicalRows, "lexicalRank", 0.3);

  return [...candidates.values()]
    .sort(
      (a, b) => b.score - a.score || a.row.chunkId.localeCompare(b.row.chunkId),
    )
    .slice(0, limit)
    .map(({ row, score }) => {
      let metadata: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(row.metadataJson) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          metadata = parsed as Record<string, unknown>;
        }
      } catch {
        // Old chunks may contain incomplete metadata; they remain searchable.
      }

      const pageNumber =
        typeof metadata.pageNumber === "number"
          ? metadata.pageNumber
          : undefined;
      const slideNumber =
        typeof metadata.slideNumber === "number"
          ? metadata.slideNumber
          : undefined;
      const sectionLabel =
        typeof metadata.sectionLabel === "string"
          ? metadata.sectionLabel
          : undefined;

      return {
        chunkId: row.chunkId,
        materialId: row.materialId,
        title: row.title,
        snippet: row.content.slice(0, 600),
        score,
        ...(pageNumber !== undefined ? { pageNumber } : {}),
        ...(slideNumber !== undefined ? { slideNumber } : {}),
        ...(sectionLabel ? { sectionLabel } : {}),
      };
    });
}

/**
 * Course-scoped hybrid retrieval using pgvector cosine distance and PostgreSQL
 * full-text ranking. Reciprocal-rank fusion keeps scores comparable without
 * pretending that raw vector distances and FTS scores share a scale.
 */
export async function retrieveCourseContext(
  courseId: string,
  query: string,
  limit = 5,
  queryEmbedding?: number[],
  embeddingModel = "text-embedding-3-small",
): Promise<CourseContext[]> {
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(limit)));
  const candidateLimit = Math.min(100, safeLimit * 8);

  const lexicalRows = await prisma.$queryRaw<RankedChunkRow[]>`
    SELECT
      c."id" AS "chunkId",
      c."materialId" AS "materialId",
      m."title" AS "title",
      c."content" AS "content",
      c."metadata"::text AS "metadataJson"
    FROM "Chunk" c
    INNER JOIN "CourseMaterial" m ON m."id" = c."materialId"
    WHERE m."courseId" = ${courseId}
      AND c."isActive" = TRUE
      AND to_tsvector('simple', c."content") @@ plainto_tsquery('simple', ${query})
    ORDER BY ts_rank_cd(
      to_tsvector('simple', c."content"),
      plainto_tsquery('simple', ${query})
    ) DESC, c."ordinal" ASC
    LIMIT ${candidateLimit}
  `;

  let semanticRows: RankedChunkRow[] = [];
  if (
    queryEmbedding &&
    queryEmbedding.length > 0 &&
    queryEmbedding.every((value) => Number.isFinite(value))
  ) {
    const vectorLiteral = "[" + queryEmbedding.join(",") + "]";
    semanticRows = await prisma.$queryRaw<RankedChunkRow[]>`
      SELECT
        c."id" AS "chunkId",
        c."materialId" AS "materialId",
        m."title" AS "title",
        c."content" AS "content",
        c."metadata"::text AS "metadataJson"
      FROM "EmbeddingReference" e
      INNER JOIN "Chunk" c ON c."id" = e."chunkId"
      INNER JOIN "CourseMaterial" m ON m."id" = c."materialId"
      WHERE m."courseId" = ${courseId}
        AND c."isActive" = TRUE
        AND e."model" = ${embeddingModel}
        AND e."dimensions" = ${queryEmbedding.length}
      ORDER BY e."vector" <=> ${vectorLiteral}::vector ASC
      LIMIT ${candidateLimit}
    `;
  }

  return rankHybridCandidates(semanticRows, lexicalRows, safeLimit);
}
