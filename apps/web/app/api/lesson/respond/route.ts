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
      select: { id: true }
    });
    if (!lesson) {
      return Response.json({ error: "Lesson not found" }, { status: 404 });
    }

    await prisma.lessonMessage.create({
      data: {
        lessonId: lesson.id,
        role: "STUDENT",
        content: payload.message
      }
    });

    const tutor = await tutorRespond(payload);

    await prisma.lessonMessage.create({
      data: {
        lessonId: lesson.id,
        role: "TUTOR",
        content: `${tutor.answer}\n\nCFU: ${tutor.checkForUnderstanding}\nPractice: ${tutor.practiceTask}`,
        citations: tutor.citations.map((citation) => ({
          chunkId: citation.chunkId,
          materialId: citation.materialId,
          title: citation.title,
          snippet: citation.snippet
        }))
      }
    });

    if (tutor.whiteboardActions.length > 0) {
      await prisma.whiteboardEvent.createMany({
        data: tutor.whiteboardActions.map((event, orderIndex) => ({
          lessonId: lesson.id,
          commandType: event.type,
          payload: event.payload,
          orderIndex
        }))
      });
    }

    return Response.json(tutor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to process tutor request" },
      { status: 400 }
    );
  }
}
