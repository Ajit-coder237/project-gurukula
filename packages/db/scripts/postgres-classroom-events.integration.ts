import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  appendClassroomEvent,
  ClassroomIdempotencyConflictError,
} from "../../../apps/web/lib/classroom/events";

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

function requireDisposableDatabaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error("DATABASE_URL is required.");
  if (process.env.ALLOW_DISPOSABLE_POSTGRES_SCHEMA !== "1") {
    throw new Error(
      "Refusing to run. Set ALLOW_DISPOSABLE_POSTGRES_SCHEMA=1 only for a disposable PostgreSQL database.",
    );
  }
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("DATABASE_URL must use PostgreSQL.");
  }
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (!/(^|[_-])(ci|test)([_-]|$)/i.test(databaseName)) {
    throw new Error(
      "Refusing to run against a database whose name does not clearly identify it as CI/test.",
    );
  }
  return url.toString();
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function isRetryableTransactionError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "P2034" || error.code === "P2002")
  );
}

async function main() {
  const baseUrl = new URL(requireDisposableDatabaseUrl());
  const schemaName = `gurukula_classroom_it_${process.pid}_${randomUUID().replaceAll("-", "")}`;
  const quotedSchema = `"${schemaName}"`;
  const adminUrl = new URL(baseUrl);
  adminUrl.searchParams.set("schema", "public");
  const testUrl = new URL(baseUrl);
  testUrl.searchParams.set("schema", schemaName);
  testUrl.searchParams.set("connection_limit", "20");

  const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  let db: PrismaClient | undefined;
  let schemaCreated = false;

  try {
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA ${quotedSchema}`);
    schemaCreated = true;

    db = new PrismaClient({ datasourceUrl: testUrl.toString() });
    await db.$connect();
    const activeSchema = await db.$queryRaw<
      Array<{ schema: string }>
    >`SELECT current_schema() AS schema`;
    assertEqual(
      activeSchema[0]?.schema,
      schemaName,
      "Prisma did not connect to the isolated schema",
    );

    // Only the columns exercised by the real append service are provisioned.
    // All DDL lives in a per-process schema and is removed in finally.
    await db.$executeRawUnsafe(`
      CREATE TYPE "ClassroomEventKind" AS ENUM (
        'SESSION_CREATED', 'PARTICIPANT_JOINED', 'PARTICIPANT_LEFT',
        'SESSION_STARTED', 'SESSION_PAUSED', 'SESSION_RESUMED',
        'SESSION_ENDED', 'SESSION_CANCELLED', 'LEARNER_MESSAGE',
        'TEACHER_TURN', 'WHITEBOARD_COMMAND', 'CHECK_FOR_UNDERSTANDING',
        'ASSESSMENT_SUBMITTED', 'MODERATION_NOTICE'
      )
    `);
    await db.$executeRawUnsafe(`
      CREATE TABLE "ClassroomSession" (
        "id" TEXT PRIMARY KEY,
        "nextEventSequence" INTEGER NOT NULL DEFAULT 0,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.$executeRawUnsafe(`
      CREATE TABLE "ClassroomEvent" (
        "id" TEXT PRIMARY KEY,
        "sessionId" TEXT NOT NULL REFERENCES "ClassroomSession"("id") ON DELETE CASCADE,
        "sequence" INTEGER NOT NULL CHECK ("sequence" > 0),
        "commandId" TEXT NOT NULL CHECK (length("commandId") BETWEEN 1 AND 128),
        "kind" "ClassroomEventKind" NOT NULL,
        "actorParticipantId" TEXT NOT NULL,
        "payload" JSONB NOT NULL CHECK (jsonb_typeof("payload") = 'object'),
        "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "ClassroomEvent_session_sequence_key" UNIQUE ("sessionId", "sequence"),
        CONSTRAINT "ClassroomEvent_session_command_key" UNIQUE ("sessionId", "commandId")
      )
    `);

    const sessionId = `session-${randomUUID()}`;
    const secondSessionId = `session-${randomUUID()}`;
    const actorParticipantId = `student-${randomUUID()}`;
    await db.$executeRaw`INSERT INTO "ClassroomSession" ("id") VALUES (${sessionId}), (${secondSessionId})`;

    const inputFor = (
      targetSessionId: string,
      commandId: string,
      payload: Record<string, unknown>,
    ) => ({
      sessionId: targetSessionId,
      commandId,
      kind: "LEARNER_MESSAGE" as const,
      actorParticipantId,
      payload,
    });

    async function appendOnce(
      targetSessionId: string,
      commandId: string,
      payload: Record<string, unknown>,
    ) {
      return db!.$transaction(
        (tx) =>
          appendClassroomEvent(
            tx,
            inputFor(targetSessionId, commandId, payload),
          ),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    }

    async function appendWithRetry(
      targetSessionId: string,
      commandId: string,
      payload: Record<string, unknown>,
    ) {
      for (let attempt = 0; attempt < 24; attempt += 1) {
        try {
          return await appendOnce(targetSessionId, commandId, payload);
        } catch (error) {
          if (error instanceof ClassroomIdempotencyConflictError) throw error;
          if (!isRetryableTransactionError(error)) throw error;

          const existing = await db!.classroomEvent.findUnique({
            where: {
              sessionId_commandId: { sessionId: targetSessionId, commandId },
            },
          });
          if (existing) {
            const samePayload =
              stableJson(existing.payload) === stableJson(payload);
            if (
              existing.kind !== "LEARNER_MESSAGE" ||
              existing.actorParticipantId !== actorParticipantId ||
              !samePayload
            ) {
              throw new ClassroomIdempotencyConflictError();
            }
            return { event: existing, duplicate: true };
          }

          if (attempt === 23) throw error;
          // Full-jitter exponential backoff prevents a thundering herd of
          // serializable retries from colliding on the same session row.
          const ceilingMs = Math.min(500, 15 * 2 ** Math.min(attempt, 5));
          const delayMs = Math.floor(ceilingMs * (0.5 + Math.random()));
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
      throw new Error("Unreachable retry state");
    }

    // Distinct concurrent commands must receive a gap-free, unique sequence.
    const concurrentCount = 32;
    const concurrentResults = await Promise.all(
      Array.from({ length: concurrentCount }, (_, index) =>
        appendWithRetry(sessionId, `parallel-${index}`, {
          message: `message-${index}`,
        }),
      ),
    );
    const sequences = concurrentResults
      .map((result) => result.event.sequence)
      .sort((a, b) => a - b);
    assertEqual(
      new Set(sequences).size,
      concurrentCount,
      "Concurrent appenders allocated duplicate sequence numbers",
    );
    assertEqual(sequences[0], 1, "First event sequence should be 1");
    assertEqual(
      sequences.at(-1),
      concurrentCount,
      "Concurrent appenders left a sequence gap",
    );
    sequences.forEach((sequence, index) =>
      assertEqual(sequence, index + 1, "Sequence order is not contiguous"),
    );

    // Simultaneous retries of one command must converge to one persisted event.
    const sharedCommandId = "concurrent-idempotency-command";
    const sharedPayload = {
      message: "one logical command",
      metadata: { source: "retry-test" },
    };
    const retryResults = await Promise.all(
      Array.from({ length: 8 }, () =>
        appendWithRetry(sessionId, sharedCommandId, sharedPayload),
      ),
    );
    assertEqual(
      new Set(retryResults.map((result) => result.event.id)).size,
      1,
      "Concurrent retries created more than one event",
    );
    assertEqual(
      retryResults.filter((result) => !result.duplicate).length,
      1,
      "Exactly one concurrent retry must create the event",
    );
    assertEqual(
      retryResults.filter((result) => result.duplicate).length,
      7,
      "Remaining concurrent retries should be idempotent duplicates",
    );

    // Key order is irrelevant, but reusing a command ID for different content is not.
    const reordered = await appendWithRetry(sessionId, sharedCommandId, {
      metadata: { source: "retry-test" },
      message: "one logical command",
    });
    assert(reordered.duplicate, "Object key order changed idempotency outcome");
    let conflictRejected = false;
    try {
      await appendWithRetry(sessionId, sharedCommandId, {
        message: "different content",
      });
    } catch (error) {
      conflictRejected = error instanceof ClassroomIdempotencyConflictError;
    }
    assert(
      conflictRejected,
      "A command ID reused with different content was accepted",
    );

    // A failed insert must roll back the sequence increment in the same transaction.
    const beforeFailure = await db.$queryRaw<
      Array<{ nextEventSequence: number }>
    >`SELECT "nextEventSequence" FROM "ClassroomSession" WHERE "id" = ${sessionId}`;
    let invalidKindRejected = false;
    try {
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE "ClassroomSession"
          SET "nextEventSequence" = "nextEventSequence" + 1
          WHERE "id" = ${sessionId}
        `;
        await tx.$executeRawUnsafe(`
          INSERT INTO "ClassroomEvent"
            ("id", "sessionId", "sequence", "commandId", "kind", "actorParticipantId", "payload")
          VALUES ('invalid-kind', '${sessionId}', 999, 'invalid-kind',
            'NOT_A_REAL_EVENT_KIND', '${actorParticipantId}', '{}'::jsonb)
        `);
      });
    } catch {
      invalidKindRejected = true;
    }
    assert(
      invalidKindRejected,
      "PostgreSQL accepted an invalid event enum value",
    );
    const afterFailure = await db.$queryRaw<
      Array<{ nextEventSequence: number }>
    >`SELECT "nextEventSequence" FROM "ClassroomSession" WHERE "id" = ${sessionId}`;
    assertEqual(
      afterFailure[0]?.nextEventSequence,
      beforeFailure[0]?.nextEventSequence,
      "Failed event insert did not roll back the sequence counter",
    );

    // Cursor replay uses an exclusive cursor, stable ordering, and page boundaries.
    const pageSize = 10;
    const firstPage = await db.classroomEvent.findMany({
      where: { sessionId, sequence: { gt: 0 } },
      orderBy: { sequence: "asc" },
      take: pageSize + 1,
    });
    assertEqual(
      firstPage.length,
      pageSize + 1,
      "Replay did not fetch one look-ahead row",
    );
    const returnedFirstPage = firstPage.slice(0, pageSize);
    const nextCursor = returnedFirstPage.at(-1)!.sequence;
    assertEqual(
      nextCursor,
      pageSize,
      "Replay cursor did not advance to last returned event",
    );
    const secondPage = await db.classroomEvent.findMany({
      where: { sessionId, sequence: { gt: nextCursor } },
      orderBy: { sequence: "asc" },
      take: pageSize + 1,
    });
    assertEqual(
      secondPage[0]?.sequence,
      pageSize + 1,
      "Replay duplicated or skipped the page boundary",
    );

    // Sequence allocation is scoped to each classroom session.
    const isolatedSessionEvent = await appendWithRetry(
      secondSessionId,
      "first-in-other-session",
      { message: "isolated" },
    );
    assertEqual(
      isolatedSessionEvent.event.sequence,
      1,
      "A new session did not start its own sequence at 1",
    );

    const persistedCount = await db.classroomEvent.count({
      where: { sessionId },
    });
    assertEqual(
      persistedCount,
      concurrentCount + 1,
      "Unexpected number of events persisted after concurrency/idempotency tests",
    );

    console.info(
      "PostgreSQL classroom event integration passed: real appendClassroomEvent service, 32 concurrent ordered appends, 8-way idempotent retry, conflict rejection, transactional rollback, exclusive cursor replay, and per-session sequence isolation.",
    );
  } finally {
    if (db) await db.$disconnect().catch(() => undefined);
    if (schemaCreated) {
      await admin
        .$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${quotedSchema} CASCADE`)
        .catch((error: unknown) => {
          console.error(
            "Could not drop the isolated classroom integration schema:",
            error instanceof Error ? error.message : "Unknown error",
          );
        });
    }
    await admin.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    "PostgreSQL classroom event integration failed:",
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
  process.exitCode = 1;
});
