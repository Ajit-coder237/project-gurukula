import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  toClassroomParticipant,
  toClassroomSessionSummary,
} from "../../../../lib/classroom/serializers";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { sessionId } = await params;
  const session = await prisma.classroomSession.findFirst({
    where: {
      id: sessionId,
      OR: [
        { hostUserId: user.id },
        {
          participants: {
            some: { userId: user.id, leftAt: null },
          },
        },
      ],
    },
    include: {
      participants: {
        where: { leftAt: null },
        orderBy: { joinedAt: "asc" },
        select: {
          userId: true,
          agentId: true,
          displayName: true,
          role: true,
          agentKind: true,
          joinedAt: true,
        },
      },
      _count: {
        select: { participants: { where: { leftAt: null } } },
      },
    },
  });

  if (!session) {
    return Response.json({ error: "Classroom not found" }, { status: 404 });
  }

  return Response.json(
    {
      session: toClassroomSessionSummary(session),
      participants: session.participants.map(toClassroomParticipant),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
