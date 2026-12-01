import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";

const schema = z.object({
  lessonId: z.string().min(1),
  conceptType: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(4000)
});

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const payload = schema.parse(await req.json());
    const lesson = await prisma.lesson.findFirst({
      where: { id: payload.lessonId, userId: user.id },
      select: { id: true }
    });
    if (!lesson) {
      return Response.json({ error: "Lesson not found" }, { status: 404 });
    }

    const job = await prisma.animationJob.create({
      data: {
        lessonId: lesson.id,
        conceptType: payload.conceptType,
        prompt: payload.prompt,
        status: "QUEUED"
      }
    });

    return Response.json({ jobId: job.id, status: job.status }, { status: 202 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to queue animation" },
      { status: 400 }
    );
  }
}
