import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import {
  createProvenanceChunks,
  replaceMaterialChunksWithEmbeddings,
} from "@tutoros/db/ingestion";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  createEmbeddings,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
} from "@/lib/ingestion/embeddings";
import {
  detectDocumentFormat,
  DocumentIngestionError,
  extractDocument,
  MAX_UPLOAD_BYTES,
} from "@/lib/ingestion/document-extractor";
import { getPrivateObjectStore } from "@/lib/storage/private-object-store";

export const runtime = "nodejs";
export const maxDuration = 300;

const materialTypeSchema = z.enum([
  "SYLLABUS",
  "BOOK",
  "NOTES",
  "SLIDES",
  "ASSIGNMENT",
  "OTHER",
]);

const MIME_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
} as const;

const DECLARED_MIME_TYPES = {
  pdf: new Set(["application/pdf", "application/octet-stream"]),
  docx: new Set([MIME_TYPES.docx, "application/octet-stream"]),
  pptx: new Set([MIME_TYPES.pptx, "application/octet-stream"]),
  txt: new Set([
    "text/plain",
    "text/plain;charset=utf-8",
    "application/octet-stream",
  ]),
} as const;

function safeDocumentTitle(filename: string) {
  const basename = filename.split(/[\\/]/).pop() ?? "course-material";
  const normalized = basename
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim()
    .slice(0, 180);

  return normalized || "course-material";
}

async function synchronizeCourseIngestionStatus(courseId: string) {
  const materials = await prisma.courseMaterial.findMany({
    where: { courseId },
    select: { ingestionStatus: true },
  });

  let status: "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" = "PENDING";
  if (
    materials.some(
      (material) =>
        material.ingestionStatus === "PENDING" ||
        material.ingestionStatus === "PROCESSING",
    )
  ) {
    status = "PROCESSING";
  } else if (
    materials.some((material) => material.ingestionStatus === "COMPLETED")
  ) {
    status = "COMPLETED";
  } else if (
    materials.some((material) => material.ingestionStatus === "FAILED")
  ) {
    status = "FAILED";
  }

  await prisma.course.update({
    where: { id: courseId },
    data: { ingestionStatus: status },
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ courseId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { courseId } = await context.params;
  const course = await prisma.course.findFirst({
    where: { id: courseId, userId: user.id },
    select: { id: true },
  });
  if (!course) {
    return Response.json({ error: "Course not found" }, { status: 404 });
  }

  let materialId: string | undefined;
  let storageKey: string | undefined;

  try {
    const form = await request.formData();
    const upload = form.get("file");
    if (!(upload instanceof File)) {
      return Response.json(
        { error: "Choose a document to upload." },
        { status: 400 },
      );
    }
    if (upload.size <= 0) {
      return Response.json(
        { error: "The selected document is empty." },
        { status: 400 },
      );
    }
    if (upload.size > MAX_UPLOAD_BYTES) {
      return Response.json(
        { error: "Documents are limited to 10 MB per upload." },
        { status: 413 },
      );
    }

    const title = safeDocumentTitle(upload.name);
    const format = detectDocumentFormat(title);
    const declaredMime = (
      upload.type || "application/octet-stream"
    ).toLowerCase();
    if (!DECLARED_MIME_TYPES[format].has(declaredMime)) {
      return Response.json(
        { error: "The file extension and declared MIME type do not match." },
        { status: 415 },
      );
    }

    const bytes = new Uint8Array(await upload.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const duplicate = await prisma.courseMaterial.findFirst({
      where: {
        courseId: course.id,
        sha256,
        ingestionStatus: { in: ["PENDING", "PROCESSING", "COMPLETED"] },
      },
      select: { id: true, title: true, ingestionStatus: true },
    });
    if (duplicate) {
      return Response.json(
        {
          error: "This exact file has already been uploaded to this course.",
          materialId: duplicate.id,
          title: duplicate.title,
          ingestionStatus: duplicate.ingestionStatus,
        },
        { status: 409 },
      );
    }

    materialId = randomUUID();
    storageKey =
      "courses/" +
      course.id +
      "/materials/" +
      materialId +
      "/" +
      materialId +
      "." +
      format;

    const materialType = materialTypeSchema.safeParse(form.get("materialType"));
    const record = await prisma.courseMaterial.create({
      data: {
        id: materialId,
        courseId: course.id,
        title,
        materialType: materialType.success ? materialType.data : "OTHER",
        storageKey,
        mimeType: MIME_TYPES[format],
        fileSize: bytes.byteLength,
        sha256,
        ingestionStatus: "PENDING",
        ingestionError: null,
      },
      select: { id: true },
    });

    const store = getPrivateObjectStore();
    await store.put({
      key: storageKey,
      body: bytes,
      contentType: MIME_TYPES[format],
      sha256,
    });

    await prisma.courseMaterial.update({
      where: { id: record.id },
      data: { ingestionStatus: "PROCESSING", ingestionError: null },
    });
    await synchronizeCourseIngestionStatus(course.id);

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
      record.id,
      preparedChunks,
      vectors,
      EMBEDDING_MODEL,
      EMBEDDING_DIMENSIONS,
    );

    // The document, active chunks, and vectors were marked COMPLETED in
    // the same transaction. Course-level aggregate status is best-effort.
    await synchronizeCourseIngestionStatus(course.id).catch((statusError) => {
      console.warn(
        "[course-material-ingestion] Unable to refresh course status.",
        statusError instanceof Error ? statusError.message : "Unknown error",
      );
    });

    return Response.json(
      {
        materialId: record.id,
        title,
        format,
        ingestionStatus: "COMPLETED",
        sourceSectionCount: extraction.sections.length,
        extractedCharacters: extraction.extractedCharacters,
        chunkCount: chunks.length,
        embeddingModel: EMBEDDING_MODEL,
        embeddingDimensions: EMBEDDING_DIMENSIONS,
      },
      { status: 201 },
    );
  } catch (error) {
    const message =
      error instanceof DocumentIngestionError
        ? error.message
        : "Document processing failed. Check the server logs and retry the upload.";

    if (materialId) {
      // Chunk/vector replacement is transactional, so a failed operation
      // leaves the previous active index untouched.
      await prisma.courseMaterial
        .updateMany({
          where: { id: materialId, course: { userId: user.id } },
          data: {
            ingestionStatus: "FAILED",
            ingestionError: message.slice(0, 500),
          },
        })
        .catch(() => undefined);
      await synchronizeCourseIngestionStatus(course.id).catch(() => undefined);
    }

    console.error("[course-material-ingestion]", {
      courseId: course.id,
      materialId,
      code:
        error instanceof DocumentIngestionError
          ? error.code
          : "PROCESSING_FAILED",
      error: error instanceof Error ? error.message : "Unknown error",
    });

    if (error instanceof DocumentIngestionError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.code === "UNSUPPORTED_FORMAT" ? 415 : 400 },
      );
    }

    return Response.json({ error: message }, { status: 502 });
  }
}
