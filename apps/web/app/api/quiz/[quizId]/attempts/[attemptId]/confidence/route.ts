import { z } from "zod";
import { applySelfAssessmentEvidence } from "@tutoros/ai";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";

class ConfidenceReflectionConflict extends Error {}

function isSerializationConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2034"
  );
}

const confidenceSchema = z
  .object({
    confidenceRating: z.number().int().min(1).max(5),
  })
  .strict();

export async function POST(
  req: Request,
  {
    params,
  }: {
    params: Promise<{ quizId: string; attemptId: string }>;
  },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  let payload: z.infer<typeof confidenceSchema>;
  try {
    payload = confidenceSchema.parse(await req.json());
  } catch {
    return Response.json(
      { error: "Confidence rating must be an integer from 1 to 5." },
      { status: 400 },
    );
  }

  const { quizId, attemptId } = await params;
  const quiz = await prisma.quiz.findFirst({
    where: { id: quizId, course: { userId: user.id } },
    select: { id: true, topicId: true },
  });
  if (!quiz) {
    return Response.json({ error: "Quiz not found" }, { status: 404 });
  }

  const attempt = await prisma.quizAttempt.findFirst({
    where: { id: attemptId, quizId: quiz.id, userId: user.id },
    select: { id: true, selfReportedConfidence: true },
  });
  if (!attempt) {
    return Response.json({ error: "Quiz attempt not found" }, { status: 404 });
  }
  if (attempt.selfReportedConfidence !== null) {
    return Response.json(
      { error: "A confidence reflection was already saved for this attempt." },
      { status: 409 },
    );
  }

  try {
    await prisma.$transaction(
      async (tx) => {
        // Claim the one allowed reflection atomically. The earlier read is a
        // fast path only; concurrent requests may both observe NULL.
        const claimed = await tx.quizAttempt.updateMany({
          where: { id: attempt.id, selfReportedConfidence: null },
          data: { selfReportedConfidence: payload.confidenceRating },
        });
        if (claimed.count !== 1) {
          throw new ConfidenceReflectionConflict();
        }

      if (quiz.topicId) {
        const masteryKey = {
          userId_topicId: { userId: user.id, topicId: quiz.topicId },
        };
        const existingMastery = await tx.masteryRecord.findUnique({
          where: masteryKey,
          select: { confidence: true },
        });
        const confidence = applySelfAssessmentEvidence(
          existingMastery?.confidence ?? 0.5,
          payload.confidenceRating,
        );
        const evidence =
          `Learner self-assessment after quiz attempt ${attempt.id}: ${payload.confidenceRating}/5.`;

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
      },
      { isolationLevel: "Serializable" },
    );
  } catch (error) {
    if (error instanceof ConfidenceReflectionConflict) {
      return Response.json(
        { error: "A confidence reflection was already saved for this attempt." },
        { status: 409 },
      );
    }
    if (isSerializationConflict(error)) {
      return Response.json(
        {
          error:
            "Another learning update happened at the same time. Please refresh and try again.",
        },
        { status: 409 },
      );
    }
    throw error;
  }

  return Response.json({
    attemptId: attempt.id,
    confidenceRating: payload.confidenceRating,
    saved: true,
  });
}
