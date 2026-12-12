import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ courseId: string; materialId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { courseId, materialId } = await context.params;
  const material = await prisma.courseMaterial.findFirst({
    where: {
      id: materialId,
      courseId,
      course: { userId: user.id },
    },
    select: {
      id: true,
      title: true,
      ingestionStatus: true,
      ingestionError: true,
      ingestionJob: {
        select: {
          status: true,
          attempts: true,
          maxAttempts: true,
          runAt: true,
          lastError: true,
        },
      },
      _count: {
        select: { chunks: { where: { isActive: true } } },
      },
    },
  });

  if (!material) {
    return Response.json({ error: "Material not found" }, { status: 404 });
  }

  return Response.json(
    {
      materialId: material.id,
      title: material.title,
      ingestionStatus: material.ingestionStatus,
      ingestionError: material.ingestionError,
      activeChunkCount: material._count.chunks,
      job: material.ingestionJob,
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    },
  );
}
