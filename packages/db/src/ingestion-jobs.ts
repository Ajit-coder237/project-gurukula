import { prisma } from "./client";

export interface ClaimedIngestionJob {
  id: string;
  materialId: string;
  attempts: number;
  maxAttempts: number;
}

export const DEFAULT_INGESTION_MAX_ATTEMPTS = 4;
export const DEFAULT_INGESTION_LEASE_MS = 15 * 60 * 1000;
export const MAX_INGESTION_RETRY_DELAY_MS = 5 * 60 * 1000;

export function calculateIngestionRetryDelayMs(attempts: number) {
  const normalizedAttempts = Number.isFinite(attempts)
    ? Math.max(1, Math.floor(attempts))
    : 1;
  return Math.min(
    1_000 * 2 ** (normalizedAttempts - 1),
    MAX_INGESTION_RETRY_DELAY_MS,
  );
}

export async function enqueueIngestionJob(
  materialId: string,
  maxAttempts = DEFAULT_INGESTION_MAX_ATTEMPTS,
) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new Error("Ingestion max attempts must be between 1 and 10.");
  }

  return prisma.$transaction(async (tx) => {
    // Transition the material under a row lock before inserting its job. The
    // orphan sweeper uses the same PENDING transition, so only one can win.
    const reserved = await tx.courseMaterial.updateMany({
      where: { id: materialId, ingestionStatus: "PENDING" },
      data: { ingestionStatus: "PROCESSING", ingestionError: null },
    });
    if (reserved.count !== 1) {
      throw new Error(
        "The uploaded material is no longer available for queueing.",
      );
    }

    return tx.ingestionJob.create({
      data: { materialId, maxAttempts },
      select: { id: true, status: true, runAt: true },
    });
  });
}

/**
 * Claims one due job, or reclaims a job whose worker lease expired.
 * PostgreSQL SKIP LOCKED ensures concurrent workers do not claim the same row.
 */
export async function claimNextIngestionJob(
  workerId: string,
  leaseMs = DEFAULT_INGESTION_LEASE_MS,
): Promise<ClaimedIngestionJob | null> {
  const expiredBefore = new Date(Date.now() - leaseMs);
  const jobs = await prisma.$queryRaw<ClaimedIngestionJob[]>`
    WITH candidate AS (
      SELECT "id"
      FROM "IngestionJob"
      WHERE
        (
          "status" = 'QUEUED'
          AND "runAt" <= NOW()
          AND "attempts" < "maxAttempts"
        )
        OR
        (
          "status" = 'PROCESSING'
          AND "lockedAt" IS NOT NULL
          AND "lockedAt" <= ${expiredBefore}
          AND "attempts" < "maxAttempts"
        )
      ORDER BY "runAt" ASC, "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "IngestionJob" AS job
    SET
      "status" = 'PROCESSING',
      "attempts" = job."attempts" + 1,
      "lockedAt" = NOW(),
      "lockedBy" = ${workerId},
      "lastError" = CASE
        WHEN job."status" = 'PROCESSING'
          THEN 'A previous worker lease expired before completion.'
        ELSE job."lastError"
      END,
      "updatedAt" = NOW()
    FROM candidate
    WHERE job."id" = candidate."id"
    RETURNING job."id", job."materialId", job."attempts", job."maxAttempts"
  `;

  return jobs[0] ?? null;
}

export async function renewIngestionJobLease(jobId: string, workerId: string) {
  const result = await prisma.ingestionJob.updateMany({
    where: { id: jobId, status: "PROCESSING", lockedBy: workerId },
    data: { lockedAt: new Date() },
  });
  return result.count === 1;
}

export async function rescheduleIngestionJob(
  jobId: string,
  workerId: string,
  runAt: Date,
  lastError: string,
) {
  const result = await prisma.ingestionJob.updateMany({
    where: { id: jobId, status: "PROCESSING", lockedBy: workerId },
    data: {
      status: "QUEUED",
      runAt,
      lockedAt: null,
      lockedBy: null,
      lastError: lastError.slice(0, 500),
    },
  });
  return result.count === 1;
}

export async function completeIngestionJob(jobId: string, workerId: string) {
  const result = await prisma.ingestionJob.updateMany({
    where: { id: jobId, status: "PROCESSING", lockedBy: workerId },
    data: {
      status: "COMPLETED",
      completedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      lastError: null,
    },
  });
  return result.count === 1;
}

export async function failIngestionJob(
  jobId: string,
  materialId: string,
  workerId: string,
  errorMessage: string,
) {
  return prisma.$transaction(async (tx) => {
    const result = await tx.ingestionJob.updateMany({
      where: { id: jobId, status: "PROCESSING", lockedBy: workerId },
      data: {
        status: "FAILED",
        lockedAt: null,
        lockedBy: null,
        lastError: errorMessage.slice(0, 500),
      },
    });

    if (result.count === 1) {
      await tx.courseMaterial.updateMany({
        where: { id: materialId },
        data: {
          ingestionStatus: "FAILED",
          ingestionError: errorMessage.slice(0, 500),
        },
      });
    }

    return result.count === 1;
  });
}

/**
 * Converts jobs that exhausted every attempt while their worker was offline
 * into terminal failures. Called before each claim cycle.
 */
export async function failExhaustedExpiredIngestionJobs(
  leaseMs = DEFAULT_INGESTION_LEASE_MS,
) {
  const expiredBefore = new Date(Date.now() - leaseMs);
  return prisma.$transaction(async (tx) => {
    const expired = await tx.$queryRaw<
      Array<{ materialId: string; lastError: string | null }>
    >`
      UPDATE "IngestionJob"
      SET
        "status" = 'FAILED',
        "lockedAt" = NULL,
        "lockedBy" = NULL,
        "lastError" = COALESCE(
          "lastError",
          'The worker lease expired after the final allowed attempt.'
        ),
        "updatedAt" = NOW()
      WHERE
        "status" = 'PROCESSING'
        AND "lockedAt" IS NOT NULL
        AND "lockedAt" <= ${expiredBefore}
        AND "attempts" >= "maxAttempts"
      RETURNING "materialId", "lastError"
    `;

    if (expired.length === 0) return 0;

    await tx.courseMaterial.updateMany({
      where: { id: { in: expired.map((job) => job.materialId) } },
      data: {
        ingestionStatus: "FAILED",
        ingestionError:
          "Processing stopped after the worker lease expired on the final retry.",
      },
    });

    return expired.length;
  });
}
