import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import {
  applyAssessmentEvidence,
  applySelfAssessmentEvidence,
} from "@tutoros/ai";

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

async function main() {
  const prisma = new PrismaClient({
    datasourceUrl: requireDisposableDatabaseUrl(),
  });
  const suffix = randomUUID();
  let userId: string | undefined;
  let courseId: string | undefined;
  let topicId: string | undefined;
  let quizId: string | undefined;
  let attemptId: string | undefined;

  try {
    await prisma.$connect();

    const user = await prisma.user.create({
      data: {
        clerkId: `postgres-it-${suffix}`,
        email: `postgres-it-${suffix}@example.invalid`,
        name: "PostgreSQL assessment integration",
      },
      select: { id: true },
    });
    userId = user.id;

    const course = await prisma.course.create({
      data: {
        userId: user.id,
        title: "Disposable assessment integration course",
        level: "UNDERGRADUATE",
        learningGoal: "DEEP_UNDERSTANDING",
      },
      select: { id: true },
    });
    courseId = course.id;

    const topic = await prisma.topic.create({
      data: {
        courseId: course.id,
        title: "Integration test topic",
        learningObjectives: ["Verify assessment persistence"],
        orderIndex: 0,
      },
      select: { id: true },
    });
    topicId = topic.id;

    const quiz = await prisma.quiz.create({
      data: {
        courseId: course.id,
        topicId: topic.id,
        title: "Disposable integration quiz",
        questions: {
          create: [
            {
              prompt: "Which option is correct?",
              questionType: "MCQ",
              options: ["A", "B"],
              answerKey: { correctOption: "A" },
              explanation: "A is the configured correct answer.",
              orderIndex: 0,
            },
          ],
        },
      },
      select: { id: true },
    });
    quizId = quiz.id;

    // Prisma's schema language does not express CHECK constraints. Ensure the
    // migration's invariant exists in this disposable DB so the test verifies
    // that the database, not only the API validator, rejects invalid ratings.
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'QuizAttempt_selfReportedConfidence_check'
            AND conrelid = '"QuizAttempt"'::regclass
        ) THEN
          ALTER TABLE "QuizAttempt"
            ADD CONSTRAINT "QuizAttempt_selfReportedConfidence_check"
            CHECK (
              "selfReportedConfidence" IS NULL OR
              ("selfReportedConfidence" >= 1 AND "selfReportedConfidence" <= 5)
            );
        END IF;
      END
      $$;
    `);

    // Persist a verified assessment and its mastery evidence atomically.
    const attempt = await prisma.$transaction(
      async (tx) => {
        const saved = await tx.quizAttempt.create({
          data: {
            quizId: quiz.id,
            userId: user.id,
            score: 100,
            responses: { "integration-question": "A" },
            misconceptions: [],
          },
          select: { id: true, score: true },
        });

        const confidence = applyAssessmentEvidence(0.5, 1, 1);
        await tx.masteryRecord.upsert({
          where: {
            userId_topicId: { userId: user.id, topicId: topic.id },
          },
          create: {
            userId: user.id,
            topicId: topic.id,
            confidence,
            evidence: `Quiz attempt ${saved.id}: 1/1 correct (100%).`,
          },
          update: {
            confidence,
            evidence: `Quiz attempt ${saved.id}: 1/1 correct (100%).`,
          },
        });

        return saved;
      },
      { isolationLevel: "Serializable" },
    );
    attemptId = attempt.id;
    assertEqual(attempt.score, 100, "Quiz attempt score was not persisted");

    const initialMastery = await prisma.masteryRecord.findUnique({
      where: {
        userId_topicId: { userId: user.id, topicId: topic.id },
      },
      select: { confidence: true },
    });
    assertEqual(
      initialMastery?.confidence,
      0.6,
      "Verified assessment evidence did not update topic mastery",
    );

    // Race two confidence reflections for the same attempt. The conditional
    // updateMany claim must permit exactly one winner; a serializable conflict
    // is an acceptable loser outcome.
    const submitReflection = (rating: number) =>
      prisma.$transaction(
        async (tx) => {
          const claimed = await tx.quizAttempt.updateMany({
            where: { id: attempt.id, selfReportedConfidence: null },
            data: { selfReportedConfidence: rating },
          });
          if (claimed.count !== 1) return false;

          const current = await tx.masteryRecord.findUnique({
            where: {
              userId_topicId: { userId: user.id, topicId: topic.id },
            },
            select: { confidence: true },
          });
          const confidence = applySelfAssessmentEvidence(
            current?.confidence ?? 0.5,
            rating,
          );
          await tx.masteryRecord.upsert({
            where: {
              userId_topicId: { userId: user.id, topicId: topic.id },
            },
            create: {
              userId: user.id,
              topicId: topic.id,
              confidence,
              evidence: `Learner self-assessment after quiz attempt ${attempt.id}: ${rating}/5.`,
            },
            update: {
              confidence,
              evidence: `Learner self-assessment after quiz attempt ${attempt.id}: ${rating}/5.`,
            },
          });
          return true;
        },
        { isolationLevel: "Serializable" },
      );

    const race = await Promise.allSettled([
      submitReflection(4),
      submitReflection(5),
    ]);
    const winners = race.filter(
      (result) => result.status === "fulfilled" && result.value === true,
    );
    assertEqual(
      winners.length,
      1,
      "Concurrent confidence submissions did not produce exactly one winner",
    );
    for (const result of race) {
      if (result.status === "rejected") {
        assert(
          isSerializationConflict(result.reason),
          "Unexpected error during concurrent confidence submission",
        );
      }
    }

    const [savedAttempt, savedMastery] = await Promise.all([
      prisma.quizAttempt.findUnique({
        where: { id: attempt.id },
        select: { selfReportedConfidence: true },
      }),
      prisma.masteryRecord.findUnique({
        where: {
          userId_topicId: { userId: user.id, topicId: topic.id },
        },
        select: { confidence: true, evidence: true },
      }),
    ]);
    const winningRating = savedAttempt?.selfReportedConfidence;
    assert(
      winningRating === 4 || winningRating === 5,
      "Exactly one confidence reflection should be persisted",
    );
    assert(
      savedMastery?.evidence.includes(`${winningRating}/5`),
      "Mastery evidence does not match the winning reflection",
    );
    assertEqual(
      savedMastery?.confidence,
      applySelfAssessmentEvidence(0.6, winningRating),
      "Self-assessment mastery update was not persisted atomically",
    );

    const duplicate = await prisma.quizAttempt.updateMany({
      where: { id: attempt.id, selfReportedConfidence: null },
      data: { selfReportedConfidence: winningRating === 4 ? 5 : 4 },
    });
    assertEqual(
      duplicate.count,
      0,
      "A second confidence reflection was accepted for the same attempt",
    );

    let invalidRatingRejected = false;
    try {
      await prisma.$executeRaw`
        UPDATE "QuizAttempt"
        SET "selfReportedConfidence" = 6
        WHERE "id" = ${attempt.id}
      `;
    } catch {
      invalidRatingRejected = true;
    }
    assert(
      invalidRatingRejected,
      "The PostgreSQL CHECK constraint accepted a confidence rating outside 1–5",
    );

    console.info(
      "PostgreSQL assessment integration passed: quiz attempt persistence, atomic mastery update, exactly-one concurrent confidence reflection, duplicate rejection, and database CHECK constraint.",
    );
  } finally {
    if (quizId) {
      await prisma.quizAttempt
        .deleteMany({ where: { quizId } })
        .catch(() => undefined);
      await prisma.quizQuestion
        .deleteMany({ where: { quizId } })
        .catch(() => undefined);
      await prisma.quiz.delete({ where: { id: quizId } }).catch(() => undefined);
    }
    if (userId && topicId) {
      await prisma.masteryRecord
        .deleteMany({ where: { userId, topicId } })
        .catch(() => undefined);
    }
    if (topicId) {
      await prisma.topic.delete({ where: { id: topicId } }).catch(() => undefined);
    }
    if (courseId) {
      await prisma.course.delete({ where: { id: courseId } }).catch(() => undefined);
    }
    if (userId) {
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    }
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    "PostgreSQL assessment integration failed:",
    error instanceof Error ? (error.stack ?? error.message) : error,
  );
  process.exitCode = 1;
});
