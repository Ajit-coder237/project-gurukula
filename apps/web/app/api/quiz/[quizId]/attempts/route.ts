import { z } from "zod";
import { applyAssessmentEvidence } from "@tutoros/ai";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  gradeQuizSubmission,
  QuizGradingError,
} from "../../../../../lib/quiz-grading";

const submissionSchema = z
  .object({
    responses: z.record(z.string().max(2_000)),
  })
  .strict()
  .superRefine((value, context) => {
    if (Object.keys(value.responses).length > 10) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A quiz submission cannot contain more than 10 answers.",
        path: ["responses"],
      });
    }
  });

export async function POST(
  req: Request,
  { params }: { params: Promise<{ quizId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  let payload: z.infer<typeof submissionSchema>;
  try {
    payload = submissionSchema.parse(await req.json());
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof z.ZodError
            ? (error.issues[0]?.message ?? "Invalid quiz submission")
            : "Invalid JSON request body",
      },
      { status: 400 },
    );
  }

  const { quizId } = await params;
  const quiz = await prisma.quiz.findFirst({
    where: { id: quizId, course: { userId: user.id } },
    select: {
      id: true,
      topicId: true,
      questions: {
        orderBy: { orderIndex: "asc" },
        select: {
          id: true,
          questionType: true,
          options: true,
          answerKey: true,
          explanation: true,
        },
      },
    },
  });

  if (!quiz) {
    return Response.json({ error: "Quiz not found" }, { status: 404 });
  }

  let graded;
  try {
    graded = gradeQuizSubmission(quiz.questions, payload.responses);
  } catch (error) {
    if (error instanceof QuizGradingError) {
      return Response.json({ error: error.message }, { status: 422 });
    }
    throw error;
  }

  const attempt = await prisma.$transaction(
    async (tx) => {
      const savedAttempt = await tx.quizAttempt.create({
        data: {
          quizId: quiz.id,
          userId: user.id,
          score: graded.score,
          responses: graded.responses,
          misconceptions: graded.incorrectQuestionIds,
        },
        select: { id: true, createdAt: true },
      });

      if (quiz.topicId) {
        const masteryKey = {
          userId_topicId: { userId: user.id, topicId: quiz.topicId },
        };
        const existingMastery = await tx.masteryRecord.findUnique({
          where: masteryKey,
          select: { confidence: true },
        });
        const confidence = applyAssessmentEvidence(
          existingMastery?.confidence ?? 0.5,
          graded.correctCount,
          graded.totalQuestions,
        );
        const evidence =
          `Quiz attempt ${savedAttempt.id}: ${graded.correctCount}/${graded.totalQuestions} correct (${graded.score}%).`;

        await tx.masteryRecord.upsert({
          where: masteryKey,
          create: {
            userId: user.id,
            topicId: quiz.topicId,
            confidence,
            evidence,
          },
          update: { confidence, evidence },
        });
      }

      return savedAttempt;
    },
    { isolationLevel: "Serializable" },
  );

  return Response.json(
    {
      attemptId: attempt.id,
      submittedAt: attempt.createdAt.toISOString(),
      score: graded.score,
      correctCount: graded.correctCount,
      totalQuestions: graded.totalQuestions,
      results: graded.results,
    },
    { status: 201 },
  );
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ quizId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { quizId } = await params;
  const quiz = await prisma.quiz.findFirst({
    where: { id: quizId, course: { userId: user.id } },
    select: { id: true },
  });
  if (!quiz) {
    return Response.json({ error: "Quiz not found" }, { status: 404 });
  }

  const attempts = await prisma.quizAttempt.findMany({
    where: { quizId: quiz.id, userId: user.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 20,
    select: {
      id: true,
      score: true,
      createdAt: true,
    },
  });

  return Response.json({
    attempts: attempts.map((attempt) => ({
      id: attempt.id,
      score: attempt.score,
      submittedAt: attempt.createdAt.toISOString(),
    })),
  });
}
