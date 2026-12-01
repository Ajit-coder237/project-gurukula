import { prisma } from "@tutoros/db/client";
import { createCourseSchema } from "@/lib/validation";
import { getOrCreateCurrentUser } from "@/lib/auth";

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const payload = createCourseSchema.parse(await req.json());
    const course = await prisma.course.create({
      data: {
        userId: user.id,
        title: payload.title,
        level: payload.level,
        learningGoal: payload.learningGoal,
        ingestionStatus: "PENDING"
      }
    });

    return Response.json({ courseId: course.id }, { status: 201 });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid course payload" },
      { status: 400 }
    );
  }
}
