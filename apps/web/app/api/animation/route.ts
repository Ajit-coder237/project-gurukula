import { z } from "zod";
import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { animationRequestSchema, queueAnimation } from "@/lib/animation";

const schema = animationRequestSchema.extend({ lessonId: z.string().min(1) });

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid animation request", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { lessonId, ...request } = parsed.data;
  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, userId: user.id },
    select: { id: true },
  });
  if (!lesson) {
    return Response.json({ error: "Lesson not found" }, { status: 404 });
  }

  try {
    const job = await queueAnimation(lesson.id, request);
    return Response.json(job, { status: 202 });
  } catch {
    return Response.json({ error: "Unable to queue animation" }, { status: 500 });
  }
}
