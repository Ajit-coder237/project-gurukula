import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { tutorMessageSchema } from "@/lib/validation";
import { tutorRespond } from "@/lib/tutorEngine";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { toTutorHistory } from "@/lib/conversation-history";
import { queueAnimation, type AnimationJobView } from "@/lib/animation";
import {
  TutorConfigurationError,
  TutorOutputError,
  TutorProviderError,
  TutorRefusalError,
  TutorTimeoutError,
} from "@/lib/tutor-response";

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const payload = tutorMessageSchema.parse(await req.json());

    // Scope the lesson lookup to its owner before reading or writing any lesson data.
    const lesson = await prisma.lesson.findFirst({
      where: { id: payload.lessonId, userId: user.id },
      select: { id: true },
    });
    if (!lesson) {
      return Response.json({ error: "Lesson not found" }, { status: 404 });
    }

    // Read prior turns before persisting the current student message so it is
    // not duplicated in the model context. Newest-first DB results are reversed
    // by the helper's caller to preserve natural conversation order.
    const previousMessages = await prisma.lessonMessage.findMany({
      where: {
        lessonId: lesson.id,
        role: { in: ["STUDENT", "TUTOR"] },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 12,
      select: { role: true, content: true },
    });
    const conversationHistory = toTutorHistory(previousMessages.reverse());

    const studentMessage = await prisma.lessonMessage.create({
      data: {
        lessonId: lesson.id,
        role: "STUDENT",
        content: payload.message,
      },
      select: { id: true, role: true, content: true, createdAt: true },
    });

    const tutor = await tutorRespond({ ...payload, conversationHistory });

    // Persist the tutor response and its whiteboard events atomically. Returning
    // event IDs lets the browser replay idempotently after refresh/reconnect.
    const { tutorMessage, whiteboardEvents } = await prisma.$transaction(
      async (tx) => {
        const savedTutorMessage = await tx.lessonMessage.create({
          data: {
            lessonId: lesson.id,
            role: "TUTOR",
            content: `${tutor.answer}\n\nCFU: ${tutor.checkForUnderstanding}\nPractice: ${tutor.practiceTask}`,
            citations: tutor.citations.map((citation) => ({
              chunkId: citation.chunkId,
              materialId: citation.materialId,
              title: citation.title,
              snippet: citation.snippet,
              ...(citation.pageNumber
                ? { pageNumber: citation.pageNumber }
                : {}),
              ...(citation.slideNumber
                ? { slideNumber: citation.slideNumber }
                : {}),
              ...(citation.sectionLabel
                ? { sectionLabel: citation.sectionLabel }
                : {}),
            })),
          },
          select: {
            id: true,
            role: true,
            content: true,
            citations: true,
            createdAt: true,
          },
        });

        const events = [];
        for (const [orderIndex, command] of tutor.whiteboardActions.entries()) {
          const event = await tx.whiteboardEvent.create({
            data: {
              lessonId: lesson.id,
              commandType: command.type,
              payload: command.payload,
              orderIndex,
            },
          });
          events.push(event);
        }
        return { tutorMessage: savedTutorMessage, whiteboardEvents: events };
      },
    );

    const messages = [
      {
        id: studentMessage.id,
        role: studentMessage.role,
        content: studentMessage.content,
        citations: [],
        createdAt: studentMessage.createdAt.toISOString(),
      },
      {
        id: tutorMessage.id,
        role: tutorMessage.role,
        content: tutorMessage.content,
        citations: tutor.citations,
        createdAt: tutorMessage.createdAt.toISOString(),
      },
    ];

    // Best effort: a render failure must not lose the saved teaching turn.
    let animationJob: AnimationJobView | undefined;
    if (tutor.recommendAnimation) {
      animationJob = await queueAnimation(lesson.id, tutor.recommendAnimation).catch(
        () => undefined,
      );
    }

    return Response.json({ ...tutor, messages, whiteboardEvents, animationJob });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json(
        { error: "Invalid tutor request", issues: error.issues },
        { status: 400 },
      );
    }

    if (error instanceof TutorRefusalError) {
      return Response.json({ error: error.message }, { status: 422 });
    }
    if (error instanceof TutorTimeoutError) {
      return Response.json({ error: error.message }, { status: 504 });
    }
    if (error instanceof TutorConfigurationError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (
      error instanceof TutorOutputError ||
      error instanceof TutorProviderError
    ) {
      return Response.json({ error: error.message }, { status: 502 });
    }

    // Do not expose provider, database, or infrastructure exception details.
    return Response.json(
      { error: "Unable to process tutor request. Please try again." },
      { status: 500 },
    );
  }
}
