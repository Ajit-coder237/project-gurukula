import { prisma } from "@tutoros/db/client";
import { retrieveCourseContext } from "@tutoros/db/retrieval";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { createQueryEmbedding } from "@/lib/ingestion/embeddings";
import { z } from "zod";

const schema = z.object({
  courseId: z.string().min(1),
  query: z.string().trim().min(1).max(8000),
});

export async function POST(req: Request) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    const payload = schema.parse(await req.json());
    const course = await prisma.course.findFirst({
      where: { id: payload.courseId, userId: user.id },
      select: { id: true },
    });
    if (!course) {
      return Response.json({ error: "Course not found" }, { status: 404 });
    }

    let queryEmbedding: number[] | undefined;
    try {
      queryEmbedding = await createQueryEmbedding(payload.query);
    } catch {
      // The database layer will still perform course-scoped full-text search.
    }

    const contexts = await retrieveCourseContext(
      course.id,
      payload.query,
      5,
      queryEmbedding,
    );
    return Response.json({ contexts });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Invalid retrieval request",
      },
      { status: 400 },
    );
  }
}
