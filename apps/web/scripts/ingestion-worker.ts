import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
type PrismaSingleton = (typeof import("@tutoros/db/client"))["prisma"];
type JobModule = typeof import("@tutoros/db/ingestion-jobs");
type ExtractorModule = typeof import("../lib/ingestion/document-extractor");

let prisma = undefined as unknown as PrismaSingleton;
let calculateIngestionRetryDelayMs =
  undefined as unknown as JobModule["calculateIngestionRetryDelayMs"];
let claimNextIngestionJob =
  undefined as unknown as JobModule["claimNextIngestionJob"];
let completeIngestionJob =
  undefined as unknown as JobModule["completeIngestionJob"];
let defaultIngestionLeaseMs = 15 * 60 * 1000;
let failExhaustedExpiredIngestionJobs =
  undefined as unknown as JobModule["failExhaustedExpiredIngestionJobs"];
let failIngestionJob = undefined as unknown as JobModule["failIngestionJob"];
let rescheduleIngestionJob =
  undefined as unknown as JobModule["rescheduleIngestionJob"];
let renewIngestionJobLease =
  undefined as unknown as JobModule["renewIngestionJobLease"];
let DocumentIngestionError =
  undefined as unknown as ExtractorModule["DocumentIngestionError"];
let processStoredCourseMaterial =
  undefined as unknown as (typeof import("../lib/ingestion/process-material"))["processStoredCourseMaterial"];
let synchronizeCourseIngestionStatus =
  undefined as unknown as (typeof import("../lib/ingestion/course-status"))["synchronizeCourseIngestionStatus"];
let getPrivateObjectStore =
  undefined as unknown as (typeof import("../lib/storage/private-object-store"))["getPrivateObjectStore"];

let workerId = "";
let pollIntervalMs = 3_000;
let leaseMs = 15 * 60 * 1000;
let heartbeatIntervalMs = 5 * 60 * 1000;
const orphanAgeMs = 10 * 60 * 1000;

let stopping = false;

function readPositiveInteger(value: string | undefined, fallback: number) {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getSafeFailureMessage(error: unknown) {
  if (error instanceof DocumentIngestionError) {
    return error.message.slice(0, 500);
  }
  return "Document processing failed after repeated attempts. Check worker logs.";
}

async function cleanOrphanedUploads() {
  const cutoff = new Date(Date.now() - orphanAgeMs);
  const orphaned = await prisma.courseMaterial.findMany({
    where: {
      fileSize: { not: null },
      createdAt: { lte: cutoff },
      ingestionJob: null,
      OR: [
        { ingestionStatus: "PENDING" },
        {
          ingestionStatus: "FAILED",
          ingestionError: "ORPHAN_CLEANUP_PENDING",
        },
      ],
    },
    select: {
      id: true,
      courseId: true,
      storageKey: true,
      ingestionStatus: true,
    },
    take: 50,
    orderBy: { createdAt: "asc" },
  });

  for (const material of orphaned) {
    try {
      // Reserve a PENDING record first. Enqueueing performs the competing
      // PENDING -> PROCESSING transition in a transaction, so cleanup cannot
      // delete a file after a job has been committed.
      if (material.ingestionStatus === "PENDING") {
        const reserved = await prisma.courseMaterial.updateMany({
          where: { id: material.id, ingestionStatus: "PENDING" },
          data: {
            ingestionStatus: "FAILED",
            ingestionError: "ORPHAN_CLEANUP_PENDING",
          },
        });
        if (reserved.count !== 1) continue;
      }

      await getPrivateObjectStore().delete(material.storageKey);
      await prisma.courseMaterial.updateMany({
        where: {
          id: material.id,
          ingestionStatus: "FAILED",
          ingestionError: "ORPHAN_CLEANUP_PENDING",
        },
        data: {
          ingestionError:
            "The upload could not be scheduled for processing. Please upload it again.",
        },
      });

      await synchronizeCourseIngestionStatus(material.courseId).catch(
        () => undefined,
      );
      console.warn("[ingestion-worker] Cleaned an orphaned material.", {
        materialId: material.id,
      });
    } catch (error) {
      console.error("[ingestion-worker] Orphan cleanup failed.", {
        materialId: material.id,
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }
}

async function processJob(job: {
  id: string;
  materialId: string;
  attempts: number;
  maxAttempts: number;
}) {
  const heartbeat = setInterval(() => {
    void renewIngestionJobLease(job.id, workerId)
      .then((renewed) => {
        if (!renewed) {
          console.error("[ingestion-worker] Job lease is no longer owned.", {
            jobId: job.id,
          });
        }
      })
      .catch((error: unknown) => {
        console.error("[ingestion-worker] Lease renewal failed.", {
          jobId: job.id,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      });
  }, heartbeatIntervalMs);
  heartbeat.unref();

  try {
    await prisma.courseMaterial.updateMany({
      where: { id: job.materialId },
      data: { ingestionStatus: "PROCESSING", ingestionError: null },
    });

    const result = await processStoredCourseMaterial(job.materialId);
    const completed = await completeIngestionJob(job.id, workerId);

    if (!completed) {
      console.error(
        "[ingestion-worker] Processed job lost its lease before completion.",
        {
          jobId: job.id,
          materialId: job.materialId,
        },
      );
    } else {
      console.info("[ingestion-worker] Material processed.", {
        jobId: job.id,
        materialId: job.materialId,
        chunks: result.chunkCount,
      });
    }
  } catch (error) {
    const message = getSafeFailureMessage(error);
    // The stored/user-facing message is sanitized; keep the real cause in the worker log.
    console.error("[ingestion-worker] Processing error.", {
      jobId: job.id,
      materialId: job.materialId,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
    if (job.attempts < job.maxAttempts) {
      const delayMs = calculateIngestionRetryDelayMs(job.attempts);
      const rescheduled = await rescheduleIngestionJob(
        job.id,
        workerId,
        new Date(Date.now() + delayMs),
        message,
      );

      if (rescheduled) {
        console.warn("[ingestion-worker] Job scheduled for retry.", {
          jobId: job.id,
          attempt: job.attempts,
          maxAttempts: job.maxAttempts,
          retryDelayMs: delayMs,
          error: message,
        });
      }
    } else {
      const failed = await failIngestionJob(
        job.id,
        job.materialId,
        workerId,
        message,
      );
      if (failed) {
        console.error("[ingestion-worker] Job reached its retry limit.", {
          jobId: job.id,
          materialId: job.materialId,
          error: message,
        });
      }
    }
  } finally {
    clearInterval(heartbeat);
    const material = await prisma.courseMaterial.findUnique({
      where: { id: job.materialId },
      select: { courseId: true },
    });
    if (material) {
      await synchronizeCourseIngestionStatus(material.courseId).catch(
        () => undefined,
      );
    }
  }
}

async function main() {
  console.info("[ingestion-worker] Started.", {
    workerId,
    pollIntervalMs,
    leaseMs,
  });

  let lastOrphanSweepAt = 0;
  while (!stopping) {
    try {
      await failExhaustedExpiredIngestionJobs(leaseMs);
      if (Date.now() - lastOrphanSweepAt >= 60_000) {
        await cleanOrphanedUploads();
        lastOrphanSweepAt = Date.now();
      }

      const job = await claimNextIngestionJob(workerId, leaseMs);
      if (job) {
        await processJob(job);
      } else {
        await sleep(pollIntervalMs);
      }
    } catch (error) {
      console.error("[ingestion-worker] Poll cycle failed.", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
      await sleep(pollIntervalMs);
    }
  }

  console.info("[ingestion-worker] Stopping after current job.");
}

async function bootstrap() {
  // Load the root .env before importing modules that construct Prisma clients.
  const workspaceEnvPath = path.resolve(process.cwd(), "../../.env");
  if (existsSync(workspaceEnvPath)) {
    process.loadEnvFile(workspaceEnvPath);
  }

  const [
    clientModule,
    jobModule,
    extractorModule,
    processorModule,
    statusModule,
    storageModule,
  ] = await Promise.all([
    import("@tutoros/db/client"),
    import("@tutoros/db/ingestion-jobs"),
    import("../lib/ingestion/document-extractor"),
    import("../lib/ingestion/process-material"),
    import("../lib/ingestion/course-status"),
    import("../lib/storage/private-object-store"),
  ]);

  prisma = clientModule.prisma;
  calculateIngestionRetryDelayMs = jobModule.calculateIngestionRetryDelayMs;
  claimNextIngestionJob = jobModule.claimNextIngestionJob;
  completeIngestionJob = jobModule.completeIngestionJob;
  defaultIngestionLeaseMs = jobModule.DEFAULT_INGESTION_LEASE_MS;
  failExhaustedExpiredIngestionJobs =
    jobModule.failExhaustedExpiredIngestionJobs;
  failIngestionJob = jobModule.failIngestionJob;
  rescheduleIngestionJob = jobModule.rescheduleIngestionJob;
  renewIngestionJobLease = jobModule.renewIngestionJobLease;
  DocumentIngestionError = extractorModule.DocumentIngestionError;
  processStoredCourseMaterial = processorModule.processStoredCourseMaterial;
  synchronizeCourseIngestionStatus =
    statusModule.synchronizeCourseIngestionStatus;
  getPrivateObjectStore = storageModule.getPrivateObjectStore;

  workerId = `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  pollIntervalMs = readPositiveInteger(
    process.env.INGESTION_WORKER_POLL_INTERVAL_MS,
    3_000,
  );
  leaseMs = readPositiveInteger(
    process.env.INGESTION_JOB_LEASE_MS,
    defaultIngestionLeaseMs,
  );
  heartbeatIntervalMs = Math.max(10_000, Math.floor(leaseMs / 3));

  process.on("SIGINT", () => {
    stopping = true;
  });
  process.on("SIGTERM", () => {
    stopping = true;
  });

  await main();
}

void bootstrap()
  .catch((error: unknown) => {
    console.error("[ingestion-worker] Fatal error.", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (prisma) await prisma.$disconnect();
  });
