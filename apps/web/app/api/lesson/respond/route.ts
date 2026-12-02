import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { tutorMessageSchema } from "@/lib/validation";
import { tutorRespond } from "@/lib/tutorEngine";
import { getOrCreateCurrentUser } from "@/lib/auth";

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

    await prisma.lessonMessage.create({
      data: {
        lessonId: lesson.id,
        role: "STUDENT",
        content: payload.message,
      },
    });

    const tutor = await tutorRespond(payload);

    // Persist the tutor response and its whiteboard events atomically. Returning
    // event IDs lets the browser replay idempotently after refresh/reconnect.
    const whiteboardEvents = await prisma.$transaction(async (tx) => {
      await tx.lessonMessage.create({
        data: {
          lessonId: lesson.id,
          role: "TUTOR",
          content: `${tutor.answer}\n\nCFU: ${tutor.checkForUnderstanding}\nPractice: ${tutor.practiceTask}`,
          citations: tutor.citations.map((citation) => ({
            chunkId: citation.chunkId,
            materialId: citation.materialId,
            title: citation.title,
            snippet: citation.snippet,
          })),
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
      return events;
    });

    return Response.json({ ...tutor, whiteboardEvents });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return Response.json(
        { error: "Invalid tutor request", issues: error.issues },
        { status: 400 },
      );
    }

    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to process tutor request",
      },
      { status: 500 },
    );
  }
}
