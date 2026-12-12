import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { fetchAnimationVideo } from "@/lib/animation";

const PASSTHROUGH_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
];

export async function GET(
  req: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { jobId } = await params;
  const job = await prisma.animationJob.findFirst({
    where: { id: jobId, lesson: { userId: user.id }, status: "COMPLETED" },
    select: { id: true },
  });
  if (!job) {
    return Response.json({ error: "Animation not found" }, { status: 404 });
  }

  let upstream: Response;
  try {
    upstream = await fetchAnimationVideo(job.id, req.headers.get("range"));
  } catch {
    return Response.json({ error: "Animation service unavailable" }, { status: 503 });
  }
  if (!upstream.ok || !upstream.body) {
    return Response.json({ error: "Video not available" }, { status: 502 });
  }

  const headers = new Headers({ "Cache-Control": "private, max-age=3600" });
  for (const name of PASSTHROUGH_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
