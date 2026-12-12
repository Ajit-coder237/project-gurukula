import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./client";
import { chunkText } from "./chunking";

export { chunkText } from "./chunking";

export interface SourceSection {
  text: string;
  pageNumber?: number;
  slideNumber?: number;
  sectionLabel?: string;
}

export interface ChunkWithProvenance {
  content: string;
  ordinal: number;
  tokenCount: number;
  metadata: {
    source: "document-ingestion";
    sourceSectionIndex: number;
    sectionLabel?: string;
    pageNumber?: number;
    slideNumber?: number;
  };
}

export interface ChunkEmbeddingInput {
  chunkId: string;
  embedding: number[];
}

export function createProvenanceChunks(
  sections: SourceSection[],
  chunkSize = 500,
  overlap = 80,
): ChunkWithProvenance[] {
  if (sections.length === 0) return [];

  const chunks: ChunkWithProvenance[] = [];
  let ordinal = 0;

  sections.forEach((section, sectionIndex) => {
    const textChunks = chunkText(section.text, chunkSize, overlap);
    for (const content of textChunks) {
      if (!content.trim()) continue;

      chunks.push({
        content,
        ordinal,
        tokenCount: Math.ceil(content.length / 4),
        metadata: {
          source: "document-ingestion",
          sourceSectionIndex: sectionIndex + 1,
          ...(section.sectionLabel
            ? { sectionLabel: section.sectionLabel }
            : {}),
          ...(section.pageNumber ? { pageNumber: section.pageNumber } : {}),
          ...(section.slideNumber ? { slideNumber: section.slideNumber } : {}),
        },
      });
      ordinal += 1;
    }
  });

  return chunks;
}

/**
 * Replaces a material's chunks and any prior embeddings atomically. Source
 * sections are chunked independently so page/slide provenance never bleeds
 * across boundaries.
 */
export async function replaceMaterialChunks(
  materialId: string,
  sections: SourceSection[],
): Promise<
  Array<{ id: string; content: string; ordinal: number; metadata: unknown }>
> {
  const chunks = createProvenanceChunks(sections);

  return prisma.$transaction(async (tx) => {
    const previousChunks = await tx.chunk.findMany({
      where: { materialId, isActive: true },
      select: { id: true },
    });
    const previousIds = previousChunks.map((chunk) => chunk.id);
    if (previousIds.length > 0) {
      await tx.embeddingReference.deleteMany({
        where: { chunkId: { in: previousIds } },
      });
      // Keep retired chunk rows because lesson messages may still cite them.
      await tx.chunk.updateMany({
        where: { id: { in: previousIds } },
        data: { isActive: false },
      });
    }

    if (chunks.length > 0) {
      await tx.chunk.createMany({
        data: chunks.map((chunk) => ({
          materialId,
          content: chunk.content,
          ordinal: chunk.ordinal,
          tokenCount: chunk.tokenCount,
          metadata: chunk.metadata,
        })),
      });
    }

    return tx.chunk.findMany({
      where: { materialId, isActive: true },
      orderBy: { ordinal: "asc" },
      select: { id: true, content: true, ordinal: true, metadata: true },
    });
  });
}

/**
 * Atomically swaps a material's chunks and embeddings. The previous searchable
 * version remains intact until every replacement vector has been validated
 * and written in the same database transaction.
 */
export async function replaceMaterialChunksWithEmbeddings(
  materialId: string,
  chunks: ChunkWithProvenance[],
  embeddings: number[][],
  model: string,
  dimensions: number,
): Promise<
  Array<{ id: string; content: string; ordinal: number; metadata: unknown }>
> {
  if (chunks.length !== embeddings.length) {
    throw new Error("Every document chunk must have exactly one embedding.");
  }
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new Error("Embedding dimensions must be a positive integer.");
  }

  const rows = chunks.map((chunk, index) => {
    const embedding = embeddings[index];
    if (
      embedding.length !== dimensions ||
      embedding.some((value) => !Number.isFinite(value))
    ) {
      throw new Error(
        "An embedding has an invalid dimension or non-finite value.",
      );
    }

    return {
      ...chunk,
      id: randomUUID(),
      embeddingId: randomUUID(),
      embedding,
    };
  });

  return prisma.$transaction(async (tx) => {
    const previousChunks = await tx.chunk.findMany({
      where: { materialId, isActive: true },
      select: { id: true },
    });
    const previousIds = previousChunks.map((chunk) => chunk.id);

    if (rows.length > 0) {
      await tx.chunk.createMany({
        data: rows.map((row) => ({
          id: row.id,
          materialId,
          content: row.content,
          ordinal: row.ordinal,
          tokenCount: row.tokenCount,
          metadata: row.metadata,
          isActive: true,
        })),
      });

      // Bound each VALUES statement to avoid PostgreSQL's parameter limit.
      for (let offset = 0; offset < rows.length; offset += 100) {
        const batch = rows.slice(offset, offset + 100);
        const values = batch.map((row) => {
          const vectorLiteral = "[" + row.embedding.join(",") + "]";
          return Prisma.sql`(
            ${row.embeddingId},
            ${row.id},
            ${vectorLiteral}::vector,
            ${model},
            ${dimensions}
          )`;
        });

        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "EmbeddingReference"
            ("id", "chunkId", "vector", "model", "dimensions")
          VALUES ${Prisma.join(values)}
        `);
      }
    }

    if (previousIds.length > 0) {
      await tx.embeddingReference.deleteMany({
        where: { chunkId: { in: previousIds } },
      });
      // Retain retired rows for historical lesson citations and auditability.
      await tx.chunk.updateMany({
        where: { id: { in: previousIds } },
        data: { isActive: false },
      });
    }

    // The material must not appear fully ingested until its active chunks and
    // vectors are committed. This update participates in the same transaction.
    await tx.courseMaterial.update({
      where: { id: materialId },
      data: { ingestionStatus: "COMPLETED", ingestionError: null },
    });

    return rows.map(
      ({ embedding: _embedding, embeddingId: _embeddingId, ...row }) => ({
        id: row.id,
        content: row.content,
        ordinal: row.ordinal,
        metadata: row.metadata,
      }),
    );
  });
}

export async function upsertChunks(materialId: string, text: string) {
  const chunks = await replaceMaterialChunks(materialId, [
    { text, sectionLabel: "Text document" },
  ]);
  return chunks.length;
}

export async function storeChunkEmbeddings(
  rows: ChunkEmbeddingInput[],
  model: string,
  dimensions: number,
) {
  if (rows.length === 0) return;
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new Error("Embedding dimensions must be a positive integer.");
  }

  for (const row of rows) {
    if (
      row.embedding.length !== dimensions ||
      row.embedding.some((value) => !Number.isFinite(value))
    ) {
      throw new Error(
        "An embedding has an invalid dimension or non-finite value.",
      );
    }
  }

  // Prisma does not yet expose pgvector as a first-class write type. Use
  // parameterized SQL values and batch inserts to stay below PostgreSQL limits.
  for (let offset = 0; offset < rows.length; offset += 100) {
    const batch = rows.slice(offset, offset + 100);
    const values = batch.map((row) => {
      const vectorLiteral = "[" + row.embedding.join(",") + "]";
      return Prisma.sql`(
        ${randomUUID()},
        ${row.chunkId},
        ${vectorLiteral}::vector,
        ${model},
        ${dimensions}
      )`;
    });

    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO "EmbeddingReference"
        ("id", "chunkId", "vector", "model", "dimensions")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("chunkId") DO UPDATE SET
        "vector" = EXCLUDED."vector",
        "model" = EXCLUDED."model",
        "dimensions" = EXCLUDED."dimensions",
        "createdAt" = CURRENT_TIMESTAMP
    `);
  }
}

export async function deleteMaterialChunks(materialId: string) {
  const chunks = await prisma.chunk.findMany({
    where: { materialId, isActive: true },
    select: { id: true },
  });
  if (chunks.length === 0) return;

  const ids = chunks.map((chunk) => chunk.id);
  await prisma.$transaction([
    prisma.embeddingReference.deleteMany({ where: { chunkId: { in: ids } } }),
    // Preserve any historical LessonMessage.chunkId references.
    prisma.chunk.updateMany({
      where: { id: { in: ids } },
      data: { isActive: false },
    }),
  ]);
}
