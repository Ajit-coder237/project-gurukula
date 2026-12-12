import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  joinClassroomSessionSchema,
  type JoinClassroomSessionPayload,
} from "../../../../../lib/classroom/validation";
import { isSameOriginRequest } from "../../../../../lib/classroom/security";
import {
  CLASSROOM_PARTICIPANT_TOKEN_TTL_MS,
  createClassroomSecret,
  hashClassroomSecret,
} from "../../../../../lib/classroom/security";
import {
  toClassroomParticipant,
  toClassroomSessionSummary,
} from "../../../../../lib/classroom/serializers";
import { ZodError } from "zod";
import { randomUUID } from "node:crypto";
import { appendClassroomEvent } from "../../../../../lib/classroom/events";

const JOINABLE_STATUSES = ["SCHEDULED", "LIVE", "PAUSED"] as const;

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

  let payload: JoinClassroomSessionPayload;
  try {
    payload = joinClassroomSessionSchema.parse(await request.json());
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof ZodError
            ? (error.issues[0]?.message ?? "Invalid invitation")
            : "Invalid JSON request body",
      },
      { status: 400 },
    );
  }

  const { sessionId } = await params;
  const now = new Date();
  const realtimeToken = createClassroomSecret();
  const tokenExpiresAt = new Date(
    now.getTime() + CLASSROOM_PARTICIPANT_TOKEN_TTL_MS,
  );
  const inviteTokenHash = hashClassroomSecret(payload.inviteToken);

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        const candidate = await tx.classroomSession.findFirst({
          where: {
            id: sessionId,
            inviteTokenHash,
            inviteExpiresAt: { gt: now },
            status: { in: [...JOINABLE_STATUSES] },
          },
          select: { id: true, hostUserId: true },
        });
        if (!candidate) return null;

        // This conditional update serializes joins against lifecycle changes.
        // If the host ends/cancels the session first, the join is rejected.
        const stillJoinable = await tx.classroomSession.updateMany({
          where: {
            id: candidate.id,
            inviteTokenHash,
            inviteExpiresAt: { gt: now },
            status: { in: [...JOINABLE_STATUSES] },
          },
          data: { updatedAt: now },
        });
        if (stillJoinable.count !== 1) return null;

        const role = candidate.hostUserId === user.id ? "HOST" : "STUDENT";
        const membershipKey = {
          sessionId_userId: { sessionId: candidate.id, userId: user.id },
        };
        const existingParticipant = await tx.classroomParticipant.findUnique({
          where: membershipKey,
          select: { id: true, leftAt: true },
        });
        const realtimeTokenHash = hashClassroomSecret(realtimeToken);
        const participant = existingParticipant
          ? await tx.classroomParticipant.update({
              where: { id: existingParticipant.id },
              data: {
                displayName: user.name?.trim() || "Learner",
                ...(existingParticipant.leftAt ? { joinedAt: now } : {}),
                leftAt: null,
                realtimeTokenHash,
                realtimeTokenExpiresAt: tokenExpiresAt,
              },
            })
          : await tx.classroomParticipant.create({
              data: {
                sessionId: candidate.id,
                userId: user.id,
                displayName: user.name?.trim() || "Learner",
                role,
                realtimeTokenHash,
                realtimeTokenExpiresAt: tokenExpiresAt,
              },
            });

        if (!existingParticipant || existingParticipant.leftAt !== null) {
          await appendClassroomEvent(tx, {
            sessionId: candidate.id,
            commandId: randomUUID(),
            kind: "PARTICIPANT_JOINED",
            actorParticipantId: user.id,
            payload: {
              participantId: user.id,
              displayName: participant.displayName,
              role: participant.role,
              joinedAt: now.toISOString(),
            },
          });
        }

        const session = await tx.classroomSession.findUnique({
          where: { id: candidate.id },
          include: {
            _count: {
              select: { participants: { where: { leftAt: null } } },
            },
          },
        });
        if (!session) return null;

        return { session, participant };
      },
      { isolationLevel: "Serializable" },
    );

    if (!result) {
      return Response.json(
        { error: "Classroom invitation is invalid or no longer active" },
        { status: 404 },
      );
    }

    return Response.json(
      {
        session: toClassroomSessionSummary(result.session),
        participant: toClassroomParticipant(result.participant),
        joinGrant: {
          sessionId,
          participantId: user.id,
          role: result.participant.role,
          token: realtimeToken,
          expiresAt: tokenExpiresAt.toISOString(),
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2034"
    ) {
      return Response.json(
        { error: "Classroom changed while joining; please retry" },
        { status: 409 },
      );
    }
    throw error;
  }
}
