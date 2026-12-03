import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { enqueueIngestionJob } from "@tutoros/db/ingestion-jobs";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  detectDocumentFormat,
  DocumentIngestionError,
  MAX_UPLOAD_BYTES,
} from "@/lib/ingestion/document-extractor";
import { synchronizeCourseIngestionStatus } from "@/lib/ingestion/course-status";
import { getPrivateObjectStore } from "@/lib/storage/private-object-store";

export const runtime = "nodejs";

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
    await prisma.courseMaterial.create({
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

    // Persist the durable job only after the private object is safely stored.
    // If enqueueing fails, the catch block removes the object and marks the
    // material failed so an orphan cannot silently remain searchable.
    const job = await enqueueIngestionJob(materialId);

    await synchronizeCourseIngestionStatus(course.id).catch((statusError) => {
      console.warn(
        "[course-material-ingestion] Unable to refresh course status.",
        statusError instanceof Error ? statusError.message : "Unknown error",
      );
    });

    return Response.json(
      {
        materialId,
        jobId: job.id,
        title,
        format,
        ingestionStatus: "PROCESSING",
        jobStatus: job.status,
      },
      { status: 202 },
    );
  } catch (error) {
    const message =
      error instanceof DocumentIngestionError
        ? error.message
        : "The upload could not be scheduled for processing. Please try again.";

    if (materialId) {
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

    if (storageKey) {
      await getPrivateObjectStore()
        .delete(storageKey)
        .catch(async (storageError) => {
          // Leave an explicit cleanup marker for the worker sweeper. Do not
          // sweep every historical FAILED material: older sync-ingestion
          // failures may still have source files retained for manual retry.
          await prisma.courseMaterial
            .updateMany({
              where: {
                id: materialId,
                ingestionStatus: "FAILED",
                ingestionJob: null,
              },
              data: { ingestionError: "ORPHAN_CLEANUP_PENDING" },
            })
            .catch(() => undefined);

          console.error("[course-material-ingestion] Upload cleanup failed.", {
            materialId,
            error:
              storageError instanceof Error
                ? storageError.message
                : "Unknown error",
          });
        });
    }

    console.error("[course-material-ingestion] Unable to enqueue upload.", {
      courseId: course.id,
      materialId,
      code:
        error instanceof DocumentIngestionError
          ? error.code
          : "UPLOAD_ENQUEUE_FAILED",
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
