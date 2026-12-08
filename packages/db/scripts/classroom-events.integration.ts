import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { appendClassroomEvent } from "../../../apps/web/lib/classroom/events";
import { toClassroomEvent } from "../../../apps/web/lib/classroom/event-serializers";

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

function isSerializationConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2034"
  );
}

function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2003"
  );
}

async function withSerializationRetry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const maxAttempts = 32;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isSerializationConflict(error) || attempt === maxAttempts - 1) {
        throw error;
      }
      // Bounded exponential backoff with jitter prevents concurrent writers
      // from retrying in lockstep against the same session row.
      const backoffMs = Math.min(250, 5 * 2 ** Math.min(attempt, 5));
      const jitterMs = Math.floor(Math.random() * 20);
      await new Promise((resolve) => setTimeout(resolve, backoffMs + jitterMs));
    }
  }
  throw new Error("Unreachable serialization retry state");
}

async function main() {
  const prisma = new PrismaClient({
    datasourceUrl: requireDisposableDatabaseUrl(),
  });
  const suffix = randomUUID();
  let userId: string | undefined;
  let courseId: string | undefined;
  let sessionId: string | undefined;
  let otherSessionId: string | undefined;

  try {
    await prisma.$connect();

    const user = await prisma.user.create({
      data: {
        clerkId: `classroom-events-it-${suffix}`,
        email: `classroom-events-it-${suffix}@example.invalid`,
        name: "Classroom event integration",
      },
      select: { id: true },
    });
    userId = user.id;

    const course = await prisma.course.create({
      data: {
        userId: user.id,
        title: "Disposable classroom event integration",
        level: "UNDERGRADUATE",
        learningGoal: "DEEP_UNDERSTANDING",
      },
      select: { id: true },
    });
    courseId = course.id;

    const session = await prisma.classroomSession.create({
      data: {
        courseId: course.id,
        hostUserId: user.id,
        title: "Concurrent event ordering test",
      },
      select: { id: true, lastEventSequence: true },
    });
    sessionId = session.id;
    assertEqual(
      session.lastEventSequence,
      0,
      "New session sequence did not start at zero",
    );

    const participant = await prisma.classroomParticipant.create({
      data: {
        sessionId: session.id,
        userId: user.id,
        displayName: "Integration Host",
        role: "HOST",
      },
      select: { id: true },
    });

    const commands = Array.from({ length: 16 }, (_, index) => ({
      commandId: randomUUID(),
      message: `Concurrent event ${index + 1}`,
    }));

    const results = await Promise.all(
      commands.map((command) =>
        withSerializationRetry(() =>
          prisma.$transaction(
            (tx) =>
              appendClassroomEvent(tx, {
                sessionId: session.id,
                actorParticipantRecordId: participant.id,
                kind: "LEARNER_MESSAGE",
                idempotencyKey: command.commandId,
                payload: { message: command.message },
              }),
            { isolationLevel: "Serializable" },
          ),
        ),
      ),
    );

    assertEqual(
      results.length,
      16,
      "Not all concurrent append operations completed",
    );
    assert(
      results.every((result) => !result.duplicate),
      "A new command was unexpectedly treated as a duplicate",
    );

    const [events, savedSession] = await Promise.all([
      prisma.classroomEvent.findMany({
        where: { sessionId: session.id },
        orderBy: { sequence: "asc" },
        include: {
          actorParticipant: { select: { userId: true, agentId: true } },
        },
      }),
      prisma.classroomSession.findUnique({
        where: { id: session.id },
        select: { lastEventSequence: true },
      }),
    ]);

    assertEqual(events.length, 16, "Concurrent event count is incorrect");
    assertEqual(
      savedSession?.lastEventSequence,
      16,
      "Sequence counter diverged from event log",
    );
    assert(
      events.every((event, index) => event.sequence === index + 1),
      "Concurrent writes produced a gap or duplicate sequence",
    );
    assert(
      events.every(
        (event) => event.actorParticipantRecordId === participant.id,
      ),
      "An event was not linked to the authenticated participant record",
    );
    assert(
      events.every(
        (event) => toClassroomEvent(event).actorParticipantId === user.id,
      ),
      "Public event actor identity does not match the roster's stable user ID",
    );

    const replayPage = await prisma.classroomEvent.findMany({
      where: { sessionId: session.id, sequence: { gt: 0 } },
      orderBy: { sequence: "asc" },
      take: 5,
      include: {
        actorParticipant: { select: { userId: true, agentId: true } },
      },
    });
    assertEqual(
      replayPage.length,
      5,
      "Cursor replay returned the wrong page size",
    );
    assertEqual(
      replayPage[0]?.sequence,
      1,
      "Cursor replay did not start at the first event",
    );
    assertEqual(
      replayPage[4]?.sequence,
      5,
      "Cursor replay did not preserve event ordering",
    );

    const otherSession = await prisma.classroomSession.create({
      data: {
        courseId: course.id,
        hostUserId: user.id,
        title: "Cross-session actor isolation test",
      },
      select: { id: true },
    });
    otherSessionId = otherSession.id;
    const otherParticipant = await prisma.classroomParticipant.create({
      data: {
        sessionId: otherSession.id,
        userId: user.id,
        displayName: "Second-session host",
        role: "HOST",
      },
      select: { id: true },
    });
    let crossSessionActorRejected = false;
    try {
      await prisma.classroomEvent.create({
        data: {
          sessionId: session.id,
          sequence: 17,
          idempotencyKey: randomUUID(),
          actorParticipantRecordId: otherParticipant.id,
          kind: "LEARNER_MESSAGE",
          payload: { message: "This actor belongs to another session" },
        },
      });
    } catch (error) {
      crossSessionActorRejected = isForeignKeyViolation(error);
    }
    assert(
      crossSessionActorRejected,
      "The database accepted an event actor from a different classroom session",
    );

    const duplicate = await prisma.$transaction(
      (tx) =>
        appendClassroomEvent(tx, {
          sessionId: session.id,
          actorParticipantRecordId: participant.id,
          kind: "LEARNER_MESSAGE",
          idempotencyKey: commands[0]!.commandId,
          payload: { message: commands[0]!.message },
        }),
      { isolationLevel: "Serializable" },
    );
    assert(
      duplicate.duplicate,
      "Retrying a committed command did not return duplicate=true",
    );
    assertEqual(
      duplicate.event.sequence,
      results[0]!.event.sequence,
      "Idempotent retry returned a different event",
    );

    const [finalCount, finalSession] = await Promise.all([
      prisma.classroomEvent.count({ where: { sessionId: session.id } }),
      prisma.classroomSession.findUnique({
        where: { id: session.id },
        select: { lastEventSequence: true },
      }),
    ]);
    assertEqual(finalCount, 16, "Idempotent retry inserted a duplicate row");
    assertEqual(
      finalSession?.lastEventSequence,
      16,
      "Idempotent retry consumed a sequence",
    );

    let negativeSequenceRejected = false;
    try {
      await prisma.$executeRaw`
        UPDATE "ClassroomSession"
        SET "lastEventSequence" = -1
        WHERE "id" = ${session.id}
      `;
    } catch {
      negativeSequenceRejected = true;
    }
    assert(
      negativeSequenceRejected,
      "The database accepted a negative session sequence counter",
    );

    console.info(
      "PostgreSQL classroom event integration passed: 16 concurrent writers, contiguous per-session sequence allocation, roster-aligned actor identity, same-session actor foreign key, nonnegative counter check, ordered cursor replay, and duplicate-command idempotency.",
    );
  } finally {
    if (otherSessionId) {
      await prisma.classroomEvent
        .deleteMany({ where: { sessionId: otherSessionId } })
        .catch(() => undefined);
      await prisma.classroomParticipant
        .deleteMany({ where: { sessionId: otherSessionId } })
        .catch(() => undefined);
      await prisma.classroomSession
        .delete({ where: { id: otherSessionId } })
        .catch(() => undefined);
    }
    if (sessionId) {
      await prisma.classroomEvent
        .deleteMany({ where: { sessionId } })
        .catch(() => undefined);
      await prisma.classroomParticipant
        .deleteMany({ where: { sessionId } })
        .catch(() => undefined);
      await prisma.classroomSession
        .delete({ where: { id: sessionId } })
        .catch(() => undefined);
    }
    if (courseId) {
      await prisma.course
        .delete({ where: { id: courseId } })
        .catch(() => undefined);
    }
    if (userId) {
      await prisma.user
        .delete({ where: { id: userId } })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    "PostgreSQL classroom event integration failed:",
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
  process.exitCode = 1;
});
