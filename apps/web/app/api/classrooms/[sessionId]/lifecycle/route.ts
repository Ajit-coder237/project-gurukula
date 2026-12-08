import { prisma } from "@tutoros/db/client";
import { getOrCreateCurrentUser } from "@/lib/auth";
import {
  classroomLifecycleSchema,
  type ClassroomLifecyclePayload,
} from "../../../../../lib/classroom/validation";
import { getClassroomLifecycleTransition } from "../../../../../lib/classroom/lifecycle";
import { isSameOriginRequest } from "../../../../../lib/classroom/security";
import { toClassroomSessionSummary } from "../../../../../lib/classroom/serializers";
import { appendClassroomEvent } from "../../../../../lib/classroom/events";
import { ZodError } from "zod";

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

  let payload: ClassroomLifecyclePayload;
  try {
    payload = classroomLifecycleSchema.parse(await request.json());
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof ZodError
            ? (error.issues[0]?.message ?? "Invalid lifecycle action")
            : "Invalid JSON request body",
      },
      { status: 400 },
    );
  }

  const { sessionId } = await params;
  const current = await prisma.classroomSession.findFirst({
    where: { id: sessionId, hostUserId: user.id },
    select: { id: true, status: true },
  });
  if (!current) {
    return Response.json({ error: "Classroom not found" }, { status: 404 });
  }

  const now = new Date();
  const transition = getClassroomLifecycleTransition(
    current.status,
    payload.action,
    now,
  );
  if (!transition) {
    return Response.json(
      {
        error: `Cannot ${payload.action.toLowerCase()} a classroom in ${current.status.toLowerCase()} state`,
      },
      { status: 409 },
    );
  }

  const isTerminal =
    transition.status === "ENDED" || transition.status === "CANCELLED";
  const data = {
    status: transition.status,
    ...(transition.startedAt ? { startedAt: transition.startedAt } : {}),
    ...(transition.endedAt ? { endedAt: transition.endedAt } : {}),
    ...(isTerminal ? { inviteTokenHash: null, inviteExpiresAt: null } : {}),
  };

  const updated = await prisma
    .$transaction(async (tx) => {
      // Resolve the event actor before mutating the session. Returning null
      // from a Prisma transaction callback commits; it does not roll back.
      // Keeping this guard first prevents a state change without its audit event.
      const hostParticipant = await tx.classroomParticipant.findFirst({
        where: { sessionId: current.id, userId: user.id, leftAt: null },
        select: { id: true },
      });
      if (!hostParticipant) return null;

      const result = await tx.classroomSession.updateMany({
        where: {
          id: current.id,
          hostUserId: user.id,
          status: current.status,
        },
        data,
      });
      if (result.count !== 1) return null;

      if (isTerminal) {
        await tx.classroomParticipant.updateMany({
          where: { sessionId: current.id },
          data: {
            realtimeTokenHash: null,
            realtimeTokenExpiresAt: null,
          },
        });
      }

      const eventKind = {
        START: "SESSION_STARTED",
        PAUSE: "SESSION_PAUSED",
        RESUME: "SESSION_RESUMED",
        END: "SESSION_ENDED",
        CANCEL: "SESSION_CANCELLED",
      } as const;
      await appendClassroomEvent(tx, {
        sessionId: current.id,
        actorParticipantRecordId: hostParticipant.id,
        kind: eventKind[payload.action],
        payload: {
          fromStatus: current.status,
          toStatus: transition.status,
          action: payload.action,
        },
      });

      return tx.classroomSession.findUnique({
        where: { id: current.id },
        include: {
          _count: {
            select: { participants: { where: { leftAt: null } } },
          },
        },
      });
    })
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

  if (!updated) {
    return Response.json(
      { error: "Classroom state changed; refresh and retry" },
      { status: 409 },
    );
  }

  return Response.json(
    { session: toClassroomSessionSummary(updated) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
