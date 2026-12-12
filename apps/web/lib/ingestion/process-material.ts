import { createHash } from "node:crypto";
import {
  createProvenanceChunks,
  replaceMaterialChunksWithEmbeddings,
} from "@tutoros/db/ingestion";
import { prisma } from "@tutoros/db/client";
import {
  createEmbeddings,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
} from "./embeddings";
import {
  detectDocumentFormat,
  DocumentIngestionError,
  extractDocument,
} from "./document-extractor";
import { synchronizeCourseIngestionStatus } from "./course-status";
import { getPrivateObjectStore } from "../storage/private-object-store";

export async function processStoredCourseMaterial(materialId: string) {
  const material = await prisma.courseMaterial.findUnique({
    where: { id: materialId },
    select: {
      id: true,
      courseId: true,
      title: true,
      storageKey: true,
      fileSize: true,
      sha256: true,
    },
  });

  if (!material) {
    throw new DocumentIngestionError(
      "The uploaded course material no longer exists.",
      "MATERIAL_NOT_FOUND",
    );
  }

  const bytes = await getPrivateObjectStore().get(material.storageKey);
  if (material.fileSize !== null && bytes.byteLength !== material.fileSize) {
    throw new DocumentIngestionError(
      "The stored document size does not match the upload record.",
      "STORAGE_INTEGRITY_FAILED",
    );
  }

  if (material.sha256) {
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (actualHash !== material.sha256) {
      throw new DocumentIngestionError(
        "The stored document failed its integrity check.",
        "STORAGE_INTEGRITY_FAILED",
      );
    }
  }

  const format = detectDocumentFormat(material.title);
  const extraction = await extractDocument(bytes, format);
  const preparedChunks = createProvenanceChunks(extraction.sections);

  if (preparedChunks.length === 0) {
    throw new DocumentIngestionError(
      "No usable text chunks could be created from this document.",
      "NO_EXTRACTABLE_TEXT",
    );
  }
  if (preparedChunks.length > 2_000) {
    throw new DocumentIngestionError(
      "This document creates too many chunks for one upload. Split it into smaller files.",
      "EXTRACTED_TEXT_LIMIT",
    );
  }

  const vectors = await createEmbeddings(
    preparedChunks.map((chunk) => chunk.content),
  );
  const chunks = await replaceMaterialChunksWithEmbeddings(
    material.id,
    preparedChunks,
    vectors,
    EMBEDDING_MODEL,
    EMBEDDING_DIMENSIONS,
  );

  await synchronizeCourseIngestionStatus(material.courseId).catch(
    (statusError) => {
      console.warn(
        "[course-material-ingestion] Unable to refresh course status.",
        statusError instanceof Error ? statusError.message : "Unknown error",
      );
    },
  );

  return {
    materialId: material.id,
    courseId: material.courseId,
    title: material.title,
    format,
    sourceSectionCount: extraction.sections.length,
    extractedCharacters: extraction.extractedCharacters,
    chunkCount: chunks.length,
    embeddingModel: EMBEDDING_MODEL,
    embeddingDimensions: EMBEDDING_DIMENSIONS,
  };
}
