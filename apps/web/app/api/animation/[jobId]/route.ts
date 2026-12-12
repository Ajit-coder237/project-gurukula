import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { refreshAnimationJob } from "@/lib/animation";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { jobId } = await params;
  const job = await prisma.animationJob.findFirst({
    where: { id: jobId, lesson: { userId: user.id } },
    select: { id: true, status: true, error: true },
  });
  if (!job) {
    return Response.json({ error: "Animation not found" }, { status: 404 });
  }

  return Response.json(await refreshAnimationJob(job), {
    headers: { "Cache-Control": "no-store" },
  });
}
