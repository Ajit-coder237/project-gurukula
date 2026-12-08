import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import { appendClassroomEvent } from "../../../../../lib/classroom/events";
import { isSameOriginRequest } from "../../../../../lib/classroom/security";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  if (!isSameOriginRequest(request)) {
    return Response.json(
      { error: "Cross-origin request rejected" },
      { status: 403 },
    );
  }

  const user = await getOrCreateCurrentUser();
  if (!user) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const { sessionId } = await params;
  const session = await prisma.classroomSession.findUnique({
    where: { id: sessionId },
    select: { id: true, hostUserId: true, status: true },
  });
  if (!session) {
    return Response.json({ error: "Classroom not found" }, { status: 404 });
  }

  const isTerminal =
    session.status === "ENDED" || session.status === "CANCELLED";
  if (session.hostUserId === user.id && !isTerminal) {
    return Response.json(
      { error: "The host must end or cancel the classroom before leaving" },
      { status: 409 },
    );
  }

  const leftAt = new Date();
  const result = await prisma
    .$transaction(
      async (tx) => {
        const participant = await tx.classroomParticipant.findFirst({
          where: { sessionId, userId: user.id, leftAt: null },
          select: { id: true },
        });
        if (!participant) return false;

        const updated = await tx.classroomParticipant.updateMany({
          where: { id: participant.id, leftAt: null },
          data: {
            leftAt,
            realtimeTokenHash: null,
            realtimeTokenExpiresAt: null,
          },
        });
        if (updated.count !== 1) return false;

        await appendClassroomEvent(tx, {
          sessionId,
          actorParticipantRecordId: participant.id,
          kind: "PARTICIPANT_LEFT",
          payload: { participantId: user.id },
          occurredAt: leftAt,
        });
        return true;
      },
      { isolationLevel: "Serializable" },
    )
    .catch((error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2034"
      ) {
        return null;
      }
      throw error;
    });

  if (result === null) {
    return Response.json(
      { error: "Classroom changed while leaving; refresh and retry" },
      { status: 409 },
    );
  }

  if (!result) {
    return Response.json(
      { error: "Active classroom membership not found" },
      { status: 404 },
    );
  }

  return Response.json(
    { sessionId, leftAt: leftAt.toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
