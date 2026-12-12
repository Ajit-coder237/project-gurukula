import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(
      `${message} (expected ${String(expected)}, got ${String(actual)})`,
    );
  }
}

function requireDisposableDatabaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is required. Point it at a disposable PostgreSQL database.",
    );
  }
  if (process.env.ALLOW_DISPOSABLE_POSTGRES_SCHEMA !== "1") {
    throw new Error(
      "Refusing to run. Set ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1 only after confirming DATABASE_URL points to a disposable PostgreSQL database.",
    );
  }

  const parsed = new URL(url);
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("DATABASE_URL must use the PostgreSQL protocol.");
  }
  return parsed;
}

async function main() {
  const baseUrl = requireDisposableDatabaseUrl();
  const schemaName = `gurukula_ingestion_it_${process.pid}_${Date.now()}`;
  const quotedSchema = `"${schemaName}"`;
  const adminUrl = new URL(baseUrl);
  adminUrl.searchParams.set("schema", "public");
  const testUrl = new URL(baseUrl);
  testUrl.searchParams.set("schema", schemaName);
  testUrl.searchParams.set("connection_limit", "20");

  const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  let scopedClient: typeof import("../src/client").prisma | undefined;
  let schemaCreated = false;

  try {
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA ${quotedSchema}`);
    schemaCreated = true;

    // Use a schema unique to this process. The test never truncates or changes
    // existing application tables, and drops only the schema it created.
    process.env.DATABASE_URL = testUrl.toString();
    const clientModule = await import("../src/client");
    const jobModule = await import("../src/ingestion-jobs");
    scopedClient = clientModule.prisma;
    const db = scopedClient;

    await db.$connect();
    assertEqual(
      await db.$queryRaw<
        Array<{ schema: string }>
      >`SELECT current_schema() AS schema`.then((rows) => rows[0]?.schema),
      schemaName,
      "Prisma did not connect to the isolated integration schema",
    );

    await db.$executeRawUnsafe(`
      CREATE TYPE "IngestionStatus" AS ENUM (
        'PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'
      )
    `);
    await db.$executeRawUnsafe(`
      CREATE TYPE "IngestionJobStatus" AS ENUM (
        'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED'
      )
    `);
    await db.$executeRawUnsafe(`
      CREATE TABLE "CourseMaterial" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "ingestionStatus" "IngestionStatus" NOT NULL DEFAULT 'PENDING',
        "ingestionError" TEXT
      )
    `);
    await db.$executeRawUnsafe(`
      CREATE TABLE "IngestionJob" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "materialId" TEXT NOT NULL UNIQUE,
        "status" "IngestionJobStatus" NOT NULL DEFAULT 'QUEUED',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "maxAttempts" INTEGER NOT NULL DEFAULT 4,
        "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "lockedAt" TIMESTAMP(3),
        "lockedBy" TEXT,
        "lastError" TEXT,
        "completedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "IngestionJob_materialId_fkey"
          FOREIGN KEY ("materialId") REFERENCES "CourseMaterial"("id")
          ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);
    await db.$executeRawUnsafe(`
      CREATE INDEX "IngestionJob_status_runAt_createdAt_idx"
      ON "IngestionJob" ("status", "runAt", "createdAt")
    `);

    const addMaterial = async (materialId: string) => {
      await db.$executeRaw`
        INSERT INTO "CourseMaterial" ("id", "ingestionStatus")
        VALUES (${materialId}, 'PENDING'::"IngestionStatus")
      `;
    };

    // 1. Insert and claim a batch concurrently. Every claim must be unique.
    const concurrentMaterialIds = Array.from(
      { length: 12 },
      () => `concurrent-${randomUUID()}`,
    );
    for (const materialId of concurrentMaterialIds) {
      await addMaterial(materialId);
      await jobModule.enqueueIngestionJob(materialId, 3);
    }

    const claims = await Promise.all(
      Array.from({ length: concurrentMaterialIds.length }, (_, index) =>
        jobModule.claimNextIngestionJob(`concurrent-worker-${index}`),
      ),
    );
    assert(
      claims.every((claim) => claim !== null),
      "Expected every concurrent worker to claim one queued job",
    );
    const claimedIds = claims.map((claim) => claim!.id);
    assertEqual(
      new Set(claimedIds).size,
      concurrentMaterialIds.length,
      "Two workers claimed the same ingestion job",
    );
    assertEqual(
      await jobModule.claimNextIngestionJob("worker-after-drain"),
      null,
      "A job was claimable after the queue had been drained",
    );

    const persistedClaims = await db.ingestionJob.findMany({
      where: { id: { in: claimedIds } },
      select: { attempts: true, status: true, lockedBy: true },
    });
    assertEqual(persistedClaims.length, 12, "Not all claims were persisted");
    assert(
      persistedClaims.every(
        (job) =>
          job.status === "PROCESSING" && job.attempts === 1 && job.lockedBy,
      ),
      "A claim did not persist its attempt count, processing state, and owner",
    );

    // 2. An expired lease is reclaimed, and the previous owner loses the lock.
    const leaseMaterialId = `lease-${randomUUID()}`;
    await addMaterial(leaseMaterialId);
    const leaseJob = await jobModule.enqueueIngestionJob(leaseMaterialId, 3);
    const firstOwner = await jobModule.claimNextIngestionJob("lease-worker-a");
    assertEqual(
      firstOwner?.id,
      leaseJob.id,
      "Could not claim the lease test job",
    );

    await db.ingestionJob.update({
      where: { id: leaseJob.id },
      data: { lockedAt: new Date(Date.now() - 120_000) },
    });
    const secondOwner = await jobModule.claimNextIngestionJob(
      "lease-worker-b",
      60_000,
    );
    assertEqual(secondOwner?.id, leaseJob.id, "Expired job was not reclaimed");
    assertEqual(
      secondOwner?.attempts,
      2,
      "Lease reclaim did not increment attempts",
    );
    assertEqual(
      await jobModule.renewIngestionJobLease(leaseJob.id, "lease-worker-a"),
      false,
      "The previous worker could still renew its expired lease",
    );
    assertEqual(
      await jobModule.renewIngestionJobLease(leaseJob.id, "lease-worker-b"),
      true,
      "The new worker could not renew the reclaimed lease",
    );
    assertEqual(
      await jobModule.completeIngestionJob(leaseJob.id, "lease-worker-b"),
      true,
      "The current lease owner could not complete its job",
    );

    // 3. A final-attempt job with an expired lease is failed with its material.
    const exhaustedMaterialId = `exhausted-${randomUUID()}`;
    await addMaterial(exhaustedMaterialId);
    const exhaustedJob = await jobModule.enqueueIngestionJob(
      exhaustedMaterialId,
      1,
    );
    const exhaustedClaim =
      await jobModule.claimNextIngestionJob("exhausted-worker");
    assertEqual(
      exhaustedClaim?.id,
      exhaustedJob.id,
      "Could not claim the exhaustion test job",
    );
    await db.ingestionJob.update({
      where: { id: exhaustedJob.id },
      data: { lockedAt: new Date(Date.now() - 120_000) },
    });
    assertEqual(
      await jobModule.failExhaustedExpiredIngestionJobs(1_000),
      1,
      "An expired final-attempt job was not transitioned to FAILED",
    );

    const [failedJob, failedMaterial] = await Promise.all([
      db.ingestionJob.findUnique({ where: { id: exhaustedJob.id } }),
      db.courseMaterial.findUnique({
        where: { id: exhaustedMaterialId },
        select: { ingestionStatus: true },
      }),
    ]);
    assertEqual(failedJob?.status, "FAILED", "The exhausted job is not FAILED");
    assertEqual(
      failedMaterial?.ingestionStatus,
      "FAILED",
      "The corresponding material is not FAILED",
    );

    console.info(
      "PostgreSQL ingestion integration passed: 12 concurrent unique claims, empty-queue behavior, lease recovery/ownership, completion, and exhausted-attempt failure.",
    );
  } finally {
    if (scopedClient) {
      await scopedClient.$disconnect().catch(() => undefined);
    }
    if (schemaCreated) {
      await admin
        .$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`)
        .catch((error: unknown) => {
          console.error(
            "Could not drop the isolated integration schema:",
            error instanceof Error ? error.message : "Unknown error",
          );
        });
    }
    await admin.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    "PostgreSQL ingestion integration failed:",
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
  process.exitCode = 1;
});
